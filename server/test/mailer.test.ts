import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { ConsoleMailer, createMailer, SmtpMailer } from "../src/lib/mailer.js";
import { Client, makeApp } from "./helpers.js";

/** A minimal plaintext SMTP server that records everything clients send to it. */
let server: Server | undefined;
async function smtpServer(opts: { rejectRecipients?: boolean } = {}) {
  const lines: string[] = [];
  const s = createServer((socket) => {
    let data = false;
    let buffer = "";
    const reply = (text: string) => socket.write(`${text}\r\n`);
    socket.on("error", () => {});
    reply("220 test ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let i = buffer.indexOf("\r\n"); i >= 0; i = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        lines.push(line);
        if (data) {
          if (line === ".") { data = false; reply("250 queued"); }
        } else if (/^EHLO/i.test(line)) reply("250-test\r\n250 AUTH PLAIN LOGIN");
        else if (/^RCPT/i.test(line)) reply(opts.rejectRecipients ? "550 no such user" : "250 ok");
        else if (/^DATA/i.test(line)) { data = true; reply("354 go ahead"); }
        else if (/^STARTTLS/i.test(line)) reply("502 not supported");
        else if (/^QUIT/i.test(line)) { reply("221 bye"); socket.end(); }
        else reply("250 ok");
      }
    });
  });
  server = s;
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  return { port: (s.address() as AddressInfo).port, lines };
}
afterEach(() => { server?.close(); server = undefined; });

const FROM = "Kaushal Dhan <no-reply@example.com>";

describe("SMTP mailer", () => {
  it("delivers a registration email, with a working link, over a real SMTP connection", async () => {
    const smtp = await smtpServer();
    const t = makeApp();
    t.ctx.mailer = new SmtpMailer({ host: "127.0.0.1", port: smtp.port, from: FROM });
    const res = await new Client(t).post("/api/auth/register", { email: "new@example.com", password: "correct-horse-battery", displayName: "New" });
    expect(res.status).toBe(201);
    expect(t.errors).toEqual([]);

    expect(smtp.lines).toContain("RCPT TO:<new@example.com>");
    expect(smtp.lines).toContain(`From: ${FROM}`);
    expect(smtp.lines).toContain("Subject: Verify your Kaushal Dhan email");
    // Undo quoted-printable, which wraps long lines and escapes "=".
    const body = smtp.lines.join("\n").replace(/=\n/g, "").replace(/=3D/g, "=");
    const token = body.match(/\/verify-email\?token=([\w-]+)/)![1]!;
    expect((await new Client(t).post("/api/auth/verify-email", { token })).status).toBe(200);
  });

  it("never sends the password over an unencrypted connection", async () => {
    const smtp = await smtpServer();
    const mailer = new SmtpMailer({ host: "127.0.0.1", port: smtp.port, user: "me", pass: "s3cret", from: FROM });
    await expect(mailer.send({ to: "a@example.com", subject: "x", text: "x" })).rejects.toThrow();
    expect(smtp.lines.filter((l) => /AUTH|MAIL FROM/i.test(l))).toEqual([]);
  });

  it("reports rejected recipients as errors", async () => {
    const smtp = await smtpServer({ rejectRecipients: true });
    const mailer = new SmtpMailer({ host: "127.0.0.1", port: smtp.port, from: FROM });
    await expect(mailer.send({ to: "a@example.com", subject: "x", text: "x" })).rejects.toThrow(/550/);
  });
});

describe("mail configuration", () => {
  it("prints to the console unless SMTP is configured", () => {
    expect(createMailer(loadConfig({}))).toBeInstanceOf(ConsoleMailer);
    const config = loadConfig({ SMTP_HOST: "smtp.example.com", SMTP_USER: "u", SMTP_PASS: "p", MAIL_FROM: FROM });
    expect(config.mail).toEqual({ host: "smtp.example.com", port: 587, user: "u", pass: "p", from: FROM });
    expect(createMailer(config)).toBeInstanceOf(SmtpMailer);
  });

  it("rejects incomplete settings instead of silently falling back to the console", () => {
    expect(() => loadConfig({ SMTP_HOST: "smtp.example.com" })).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ SMTP_HOST: "smtp.example.com", MAIL_FROM: FROM, SMTP_USER: "u" })).toThrow(/SMTP_PASS/);
    expect(() => loadConfig({ SMTP_USER: "u", SMTP_PASS: "p" })).toThrow(/SMTP_HOST/);
  });
});
