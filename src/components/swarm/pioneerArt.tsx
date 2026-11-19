/**
 * Pioneer art assets (B5 visual pass) — the seven roster seats as Memex
 * line-emblems, drawn in the app's 15px stroke-icon language (the same style
 * as the sidebar icons and the Loadout slot glyphs).
 *
 * Grounding, verified 2026-10-03 against the originator (Memex_Core):
 * - seat keys mirror `role_model_resolver._ROLE_ENV_MAP` (coordinator,
 *   architect, coder, devops, researcher, analyst, verifier);
 * - display labels follow the desktop's ROUTING_ROWS ("Coder" for code,
 *   "Coordinator" for collective.coordinator, the role names for the rest);
 * - hover persona mirrors WORKER_PIONEERS pools[0] in
 *   agents/coordination/pioneers.py (Shannon, Babbage, Knuth, Cerf, Codd,
 *   Hoare). The runtime has NO coordinator pool — that emblem's title stays
 *   the bare seat name; inventing a persona there would be a lie in a
 *   tooltip. pioneerArt.test.tsx pins this mapping so runtime drift shows up
 *   as a failing test, not stale UI.
 */

export interface PioneerSeat {
  key: string;
  label: string;
  persona?: string;
}

export const PIONEER_SEATS: PioneerSeat[] = [
  { key: "coordinator", label: "Coordinator" },
  { key: "coder", label: "Coder", persona: "Knuth" },
  { key: "architect", label: "Architect", persona: "Babbage" },
  { key: "researcher", label: "Researcher", persona: "Shannon" },
  { key: "analyst", label: "Analyst", persona: "Codd" },
  { key: "verifier", label: "Verifier", persona: "Hoare" },
  { key: "devops", label: "DevOps", persona: "Cerf" },
];

/** Line motifs, 16×16 viewBox, stroke inherits currentColor. */
function motif(key: string) {
  switch (key) {
    case "coordinator": // a hub conducting four seats
      return (
        <>
          <circle cx="8" cy="8" r="2" />
          <path d="M8 6 V2.6 M8 10 V13.4 M6 8 H2.6 M10 8 H13.4" />
          <circle cx="8" cy="2" r="0.9" />
          <circle cx="8" cy="14" r="0.9" />
          <circle cx="2" cy="8" r="0.9" />
          <circle cx="14" cy="8" r="0.9" />
        </>
      );
    case "coder": // chevrons over a baseline
      return <path d="M5.6 5 L2.8 8 L5.6 11 M10.4 5 L13.2 8 L10.4 11 M4.4 13.6 H11.6" />;
    case "architect": // drafting compass with scribed arc
      return (
        <>
          <circle cx="8" cy="3.2" r="1.1" />
          <path d="M7.2 4.2 L4.4 12.4 M8.8 4.2 L11.6 12.4" />
          <path d="M5.4 9 H10.6" />
          <path d="M4.8 13.2 A6.2 6.2 0 0 0 11.2 13.2" />
        </>
      );
    case "researcher": // flask — the wet lab of information
      return (
        <>
          <path d="M6.8 2 H9.2 V6 L12.6 12.2 A1.2 1.2 0 0 1 11.5 14 H4.5 A1.2 1.2 0 0 1 3.4 12.2 L6.8 6 Z" />
          <path d="M5 10.2 H11" />
        </>
      );
    case "analyst": // balance
      return (
        <>
          <path d="M8 2.4 V12.4 M4.8 14.2 H11.2 M8 14.2 H8" />
          <path d="M2.8 5.2 H13.2" />
          <path d="M2.8 5.2 L1.4 8.6 A1.7 1.7 0 0 0 4.2 8.6 Z M13.2 5.2 L11.8 8.6 A1.7 1.7 0 0 0 14.6 8.6 Z" />
        </>
      );
    case "verifier": // shield with a check
      return (
        <>
          <path d="M8 1.8 L13 3.8 V7.6 C13 10.8 10.8 12.8 8 13.6 C5.2 12.8 3 10.8 3 7.6 V3.8 Z" />
          <path d="M5.9 7.4 L7.5 9 L10.3 5.7" />
        </>
      );
    case "devops": // gear
      return (
        <>
          <circle cx="8" cy="8" r="2.6" />
          <circle cx="8" cy="8" r="0.5" />
          <path d="M8 2.8 V4.6 M8 11.4 V13.2 M2.8 8 H4.6 M11.4 8 H13.2 M4.3 4.3 L5.6 5.6 M10.4 10.4 L11.7 11.7 M11.7 4.3 L10.4 5.6 M5.6 10.4 L4.3 11.7" />
        </>
      );
    default: // unknown seat reads as a plain marker, never a wrong emblem
      return <path d="M8 2.5 L13.5 8 L8 13.5 L2.5 8 Z" />;
  }
}

export function PioneerEmblem({ seat, size = 15 }: { seat: string; size?: number }) {
  const found = PIONEER_SEATS.find(s => s.key === seat);
  const label = found?.label ?? seat;
  const title = found?.persona ? `${label} · ${found.persona}` : label;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
      role="img"
      aria-label={title}
      data-testid={`pioneer-emblem-${seat}`}
    >
      <title>{title}</title>
      {motif(seat)}
    </svg>
  );
}
