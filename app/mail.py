import os
import secrets
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from app.database import DATA_DIR


def send_confirmation(email: str, subject: str, body: str):
    message = EmailMessage()
    message["From"] = os.getenv("ATELIER_MAIL_FROM", "Sera <bookings@atelier.example>")
    message["To"] = email
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain="atelier.example")
    message.set_content(body)
    host = os.getenv("ATELIER_SMTP_HOST")
    if not host:
        # Offline demo mailbox; never served by the web application.
        outbox = DATA_DIR / "outbox"
        outbox.mkdir(parents=True, exist_ok=True)
        (outbox / f"{secrets.token_hex(16)}.eml").write_bytes(message.as_bytes())
        return
    with smtplib.SMTP(host, int(os.getenv("ATELIER_SMTP_PORT", "1025")), timeout=5) as smtp:
        if os.getenv("ATELIER_SMTP_TLS") == "1":
            smtp.starttls(context=ssl.create_default_context())
        if login := os.getenv("ATELIER_SMTP_USER"):
            smtp.login(login, os.environ["ATELIER_SMTP_PASSWORD"])
        smtp.send_message(message)
