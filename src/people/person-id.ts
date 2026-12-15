// Pure: which person ids may be sent to the Gateway.

const UNSENDABLE = /[\s\p{Cc}\p{Cf}]/u;

export function isSendablePersonId(id: string): boolean {
  return id.length >= 1 && id.length <= 256 && !UNSENDABLE.test(id) && !id.startsWith("git:");
}
