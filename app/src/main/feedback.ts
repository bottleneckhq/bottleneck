import { app } from "electron";
import { z } from "zod";

/** Production EarlyAccess.sh form endpoint for the Feedback tab. */
const FEEDBACK_URL =
  "https://app.earlyaccess.sh/v1/f/form_pub_3kb5fw2imauw4idntwhrcj2jrrmfa5lr/submissions";

const feedbackSchema = z.object({
  message: z.string().trim().min(1, "Write a message first").max(5000),
  email: z
    .union([z.email("Enter a valid email address"), z.literal(""), z.null()])
    .transform((email) => email || null),
});

/** Sends user feedback with the app version and platform so reports can be triaged. */
export async function submitFeedback(input: unknown): Promise<void> {
  const parsed = feedbackSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid feedback");
  const { message, email } = parsed.data;
  const response = await fetch(FEEDBACK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      ...(email ? { email } : {}),
      appVersion: app.getVersion(),
      platform: `${process.platform}-${process.arch}`,
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new Error("Feedback could not be sent. Check your connection and try again.");
  });
  if (!response.ok) throw new Error(`Feedback could not be sent (status ${response.status})`);
}
