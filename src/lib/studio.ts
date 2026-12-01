import type { ExperienceId, MemexMode } from "../types/memex";
import type { FeatureKey } from "./user-permissions";

/**
 * Studio is the one workspace for making things: prototypes, sites and decks
 * (Design), images and 3D concepts (Art). What the user picks decides which
 * conversation bucket and backend mode run, so nothing is left to be guessed
 * from the wording of a prompt.
 */
export type StudioKind = "prototype" | "site" | "deck" | "image" | "model3d";

export interface StudioKindConfig {
  id: StudioKind;
  label: string;
  /** The backend feature that must be allowed for this kind. */
  feature: FeatureKey;
  /** Conversation bucket. Kinds that share one share a history. */
  experience: ExperienceId;
  lockMode: MemexMode;
  lockModeLabel?: string;
  title: string;
  blurb: string;
  placeholder: string;
  examples: string[];
}

export const STUDIO_KINDS: StudioKindConfig[] = [
  {
    id: "prototype", label: "Prototype", feature: "design", experience: "product_design", lockMode: "design",
    title: "Prototype an app or interface",
    blurb: "Start with the problem and the audience. Memex works through requirements, structure, interactions and visual direction, and produces a page you can open.",
    placeholder: "Describe the product, workflow, or interface you want to design…",
    examples: [
      "Turn this rough workflow into an interactive desktop app.",
      "Design a dashboard for tracking a home build.",
      "Develop a visual system and component plan for a new product.",
      "Create a responsive control panel with clear states and safeguards.",
    ],
  },
  {
    id: "site", label: "Site", feature: "design", experience: "sites", lockMode: "design",
    title: "Build a web site",
    blurb: "Plan, design and build a web experience, from audience and structure through pages and visual direction.",
    placeholder: "Describe the site you want to create…",
    examples: [
      "Create a polished landing page for Memex Desktop.",
      "Design a client portal with clear account and project states.",
      "Turn this product idea into a responsive marketing site.",
      "Plan an internal operations dashboard for my workspace.",
    ],
  },
  {
    id: "deck", label: "Deck", feature: "design", experience: "product_design", lockMode: "design",
    title: "Make a slide deck",
    blurb: "A presentation as a self-contained page. It shares its history with Prototype.",
    placeholder: "What is the presentation about, and who is it for?",
    examples: [
      "Create a slide deck pitching a small robotics project to investors.",
      "Make a slide deck that explains how our release process works.",
      "Create a slide deck for a ten-minute project update.",
    ],
  },
  {
    id: "image", label: "Image", feature: "art", experience: "design", lockMode: "chat", lockModeLabel: "Image",
    title: "Create an image",
    blurb: "Generate images and media concepts with your active Memex routing profile.",
    placeholder: "Describe the image or media concept to generate…",
    examples: [
      "A cosmic library, oil painting style",
      "Album cover, synthwave aesthetic",
      "Product render for a compact household robot",
    ],
  },
  {
    id: "model3d", label: "3D concept", feature: "art", experience: "design", lockMode: "chat", lockModeLabel: "3D",
    title: "Concept a 3D model",
    blurb: "Concept art first, then a 3D pipeline when the idea should become a manufacturable model. It shares its history with Image.",
    placeholder: "Describe the 3D model or character to concept…",
    examples: [
      "Low-poly 3D character concept for a local AI assistant",
      "A wall-mounted holder for a game controller",
      "Action figure of a friendly maintenance robot",
    ],
  },
];

export const studioKind = (id: StudioKind): StudioKindConfig => STUDIO_KINDS.find((k) => k.id === id) ?? STUDIO_KINDS[0];

/** The kind to land on when opening a conversation from a given bucket. */
export const studioKindForExperience = (experience: ExperienceId): StudioKind | null =>
  experience === "product_design" ? "prototype" : experience === "sites" ? "site" : experience === "design" ? "image" : null;
