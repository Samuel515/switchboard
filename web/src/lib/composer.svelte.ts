import type { AttachmentInfo } from "./checks";

/** What's being typed right now, so the inspector's tips can react to it. */
export const composer = $state<{ key: string; text: string; attachments: AttachmentInfo[] }>({ key: "", text: "", attachments: [] });
