import type { RunSlot } from "./results";

export function Slot({ slot }: { slot: RunSlot }) {
  return <span className={`slot slot-${slot.toLowerCase()}`}>{slot}</span>;
}
