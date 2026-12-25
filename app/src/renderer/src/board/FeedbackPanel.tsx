import { useState, type FormEvent } from "react";

import styles from "../App.module.css";
import { remoteErrorMessage } from "./task-display";

export function FeedbackPanel() {
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setSent(false);
    setError(null);
    try {
      await window.bottleneck.submitFeedback({ message, email: email.trim() || null });
      setMessage("");
      setEmail("");
      setSent(true);
    } catch (reason) {
      setError(remoteErrorMessage(reason));
    } finally {
      setSending(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <p className={styles.help}>
        Tell us what's working, what isn't, or what you'd like to see in Bottleneck.
      </p>
      <fieldset className={styles.fields} disabled={sending}>
        <label>
          Message
          <textarea
            name="message"
            autoFocus
            required
            rows={6}
            maxLength={5000}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
        <label>
          Email (optional)
          <input
            type="email"
            name="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
          <span className={styles.help}>
            So we can follow up with questions or let you know when it's addressed.
          </span>
        </label>
      </fieldset>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.formFooter}>
        {sent && (
          <span className={styles.composerSaveStatus} role="status">
            Thanks, your feedback was sent.
          </span>
        )}
        <button type="submit" className={styles.primary} disabled={sending || !message.trim()}>
          {sending ? "Sending…" : "Send feedback"}
        </button>
      </div>
    </form>
  );
}
