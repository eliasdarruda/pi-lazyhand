import { DateTime } from "./vendor/luxon.js";

export function formatStart(slot) {
  return DateTime.fromISO(slot.startsAt).toFormat("ccc, LLL d, h:mm a");
}
