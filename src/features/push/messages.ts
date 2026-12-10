// Copy for the push opt-in control, shared by the server actions and the
// component (a "use server" file may export only async functions).

export const PUSH_UNAVAILABLE_MESSAGE = "Push notifications are not available yet.";
export const PUSH_UNSUPPORTED_MESSAGE = "This browser does not support push notifications.";
/** The one sentence about iOS: Apple allows web push only for an installed app. */
export const PUSH_IOS_MESSAGE =
  "On iPhone and iPad, push notifications work only after you add Giya to your Home Screen, on iOS 16.4 or later.";
export const PUSH_BLOCKED_MESSAGE =
  "Notifications are blocked for Giya in this browser. Allow them in your browser settings, then come back here.";
export const PUSH_UNSUPPORTED_SERVICE_MESSAGE =
  "This browser's push service is not supported yet, so push could not be turned on.";
export const PUSH_FAILED_MESSAGE = "That did not save. Please try again.";
export const PUSH_SIGNED_OUT_MESSAGE = "You need to be signed in to do that.";
