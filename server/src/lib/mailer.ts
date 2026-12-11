import { createTransport } from "nodemailer";
import type { Config, MailConfig } from "../config.js";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/**
 * Development mailer: prints the message (including verification / reset links) to the console.
 * Used when SMTP is not configured.
 */
export class ConsoleMailer implements Mailer {
  async send(mail: Mail): Promise<void> {
    console.log(`\n📧 To: ${mail.to}\n   Subject: ${mail.subject}\n   ${mail.text.replace(/\n/g, "\n   ")}\n`);
  }
}

/** Sends through any SMTP provider. `send` rejects if the server doesn't accept the message. */
export class SmtpMailer implements Mailer {
  private readonly transport;

  constructor(private readonly cfg: MailConfig) {
    this.transport = createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.port === 465, // TLS from the start; other ports upgrade with STARTTLS
      // Never send credentials in the clear. Without credentials (a local test server), TLS stays optional.
      requireTLS: cfg.user !== undefined,
      ...(cfg.user !== undefined ? { auth: { user: cfg.user, pass: cfg.pass ?? "" } } : {}),
      // Registration waits for the mail server, so give up long before the library's defaults (minutes).
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  async send(mail: Mail): Promise<void> {
    await this.transport.sendMail({ from: this.cfg.from, to: mail.to, subject: mail.subject, text: mail.text });
  }

  /** Checks connection and login without sending anything. */
  async verify(): Promise<void> {
    await this.transport.verify();
  }
}

export const createMailer = (config: Config): ConsoleMailer | SmtpMailer => (config.mail ? new SmtpMailer(config.mail) : new ConsoleMailer());

/** Test mailer: keeps messages in memory. */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  last(to?: string): Mail | undefined {
    return [...this.sent].reverse().find((m) => !to || m.to.toLowerCase() === to.toLowerCase());
  }
}
