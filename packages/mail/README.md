# Mail

Sending email, for invites and recovery links (see [docs/security-plan.md](../../docs/security-plan.md)).

| Transport | Used for | Settings (ledger) |
| --- | --- | --- |
| `log` | Development. Nothing is sent: each email is written to the log and saved as `.html` and `.txt` files | `MAIL_LOG_DIR` |
| `ses` | The hosted Apturo service: Amazon SES through the AWS SDK | `AWS_SES_REGION`, optional `AWS_SES_ACCESS_KEY_ID` and `AWS_SES_SECRET_ACCESS_KEY` (otherwise the normal AWS credential chain) |
| `smtp` | Clubs hosting their own copy: any SMTP server, through Nodemailer | `SMTP_URL` |

`MAIL_FROM` sets the sender for `ses` and `smtp`. Every email has an HTML and a plain-text part; `simpleEmail()` builds both from a heading, paragraphs and one button. `MemoryMailer` keeps sent emails for tests and can be told to fail.
