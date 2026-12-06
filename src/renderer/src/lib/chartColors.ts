/**
 * Series colours, defined once (docs/design/design-system.md#series-colours)
 * from the theme's series palette (`--series-<hue>`, set by themes.ts).
 * Charts, legends and type dots take their colour from here, never inline.
 */
import { EVENT_TYPES, type EventType } from "../../../core/model";

/** Each event type's series colour. Other is neutral: the foreground mixed into the background. */
export const EVENT_TYPE_COLOR: Readonly<Record<EventType, string>> = {
  motion: "var(--series-orange)",
  sound: "var(--series-purple)",
  person: "var(--series-blue)",
  vehicle: "var(--series-aqua)",
  pet: "var(--series-green)",
  package: "var(--series-yellow)",
  other: "color-mix(in srgb, var(--color-foreground) 45%, var(--color-background))",
};

/** Each event type's name in the UI. */
export const EVENT_TYPE_LABEL: Readonly<Record<EventType, string>> = {
  motion: "Motion",
  sound: "Sound",
  person: "Person",
  vehicle: "Vehicle",
  pet: "Pet",
  package: "Package",
  other: "Other",
};

/** Event types in series order (the chart stacks and the Type filter lists them this way). */
export const EVENT_TYPE_ORDER: ReadonlyArray<EventType> = EVENT_TYPES;
