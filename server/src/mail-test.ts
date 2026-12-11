import "dotenv/config";
import { loadConfig } from "./config.js";
import { createMailer } from "./lib/mailer.js";
import * as v from "./lib/validate.js";

/**
 * Sends one test message with the SMTP settings from server/.env:
 *
 *   npm run mail:test -- you@example.com
 */
const to = v.email.safeParse(process.argv[2]);
const config = loadConfig();
if (!to.success) {
  console.error("Usage: npm run mail:test -- you@example.com");
  process.exitCode = 1;
} else if (!config.mail) {
  console.error("SMTP is not configured: set SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM in server/.env first.");
  process.exitCode = 1;
} else {
  try {
    await createMailer(config).send({ to: to.data, subject: "Kaushal Dhan test email", text: "Email delivery from Kaushal Dhan works." });
    console.log(`${config.mail.host} accepted the message for ${to.data}. Check the inbox (and the spam folder).`);
  } catch (err) {
    console.error(`Could not send via ${config.mail.host}:${config.mail.port}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
