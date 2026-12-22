import nodemailer, { type Transporter } from "nodemailer";
import type { IMailer, MailMessage } from "../../domain/services";

export class NodemailerMailer implements IMailer {
    private readonly transport: Transporter;

    constructor(smtpUrl: string) {
        this.transport = nodemailer.createTransport({
            url: smtpUrl,
            // Un port bloqué ne répond jamais : échouer vite plutôt que bloquer la requête deux minutes.
            connectionTimeout: 8_000,
            greetingTimeout: 8_000,
            socketTimeout: 15_000,
        });
    }

    async send(message: MailMessage): Promise<void> {
        await this.transport.sendMail({
            from: message.from,
            to: message.to,
            subject: message.subject,
            text: message.text,
            html: message.html,
            headers: message.headers,
            inReplyTo: message.inReplyTo,
            references: message.inReplyTo,
            attachments: message.attachments?.map((a) => ({
                filename: a.filename,
                content: Buffer.from(a.content),
                contentType: a.contentType,
            })),
        });
    }

    close(): void {
        this.transport.close();
    }
}
