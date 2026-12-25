import { eventSchema, uuidV7Schema } from "#schema";
import { z } from "zod";

/**
 * Push channel for the timeline. Not a request/response operation: the host
 * delivers `eventsNotificationSchema` values for as long as the subscription lasts.
 * `afterId` resumes after that event. UUIDv7 ids are time-ordered.
 */
export const eventsSubscriptionSchema = z.object({
  projectId: z.exactOptional(uuidV7Schema),
  taskId: z.exactOptional(uuidV7Schema),
  afterId: z.exactOptional(uuidV7Schema),
});

export type EventsSubscription = z.infer<typeof eventsSubscriptionSchema>;

export const eventsNotificationSchema = z.object({
  event: eventSchema,
});

export type EventsNotification = z.infer<typeof eventsNotificationSchema>;
