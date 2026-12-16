export type ActiveTab = "starter" | "todo" | "day-check" | "interview" | "notes";

export type AvailableTime = "10 min" | "20 min" | "45 min" | "1 hodina";

export type EnergyLevel = "nízká" | "střední" | "vysoká";

export interface MicroStep {
  title: string;
  detail: string;
  estimatedMinutes: string;
}

export interface StepsResponse {
  encouragement: string;
  steps: MicroStep[];
}

export interface TodoColorOption {
  hex: string;
  name: string;
  darkIcon?: boolean;
}

export const TODO_COLORS: TodoColorOption[] = [
  // Světlé odstíny (horní řada)
  { hex: "#F472B6", name: "Světle růžová" },
  { hex: "#F87171", name: "Světle červená" },
  { hex: "#FB923C", name: "Světle oranžová" },
  { hex: "#FACC15", name: "Světle žlutá", darkIcon: true },
  { hex: "#4ADE80", name: "Světle zelená", darkIcon: true },
  { hex: "#2DD4BF", name: "Světle tyrkysová", darkIcon: true },
  { hex: "#60A5FA", name: "Světle modrá" },
  { hex: "#C084FC", name: "Světle fialová" },
  { hex: "#C2855A", name: "Světle hnědá" },
  { hex: "#94A3B8", name: "Světle šedá" },
  // Tmavé odstíny (spodní řada)
  { hex: "#BE185D", name: "Tmavě růžová" },
  { hex: "#B91C1C", name: "Tmavě červená" },
  { hex: "#C2410C", name: "Tmavě oranžová" },
  { hex: "#CA8A04", name: "Tmavě žlutá" },
  { hex: "#15803D", name: "Tmavě zelená" },
  { hex: "#0F766E", name: "Tmavě tyrkysová" },
  { hex: "#1D4ED8", name: "Tmavě modrá" },
  { hex: "#6D28D9", name: "Tmavě fialová" },
  { hex: "#78350F", name: "Tmavě hnědá" },
  { hex: "#475569", name: "Tmavě šedá" },
];

export const DEFAULT_TODO_COLOR = TODO_COLORS[6].hex;

export interface TodoItem {
  id: string;
  text: string;
  completed: boolean;
  dueDate: string; // YYYY-MM-DD
  time?: string; // HH:MM or empty
  color?: string; // #RRGGBB from TODO_COLORS
  sourceTask?: string;
  meta?: string;
  createdAt: number;
}

export type WorkloadLevel = "lehky" | "primereny" | "pretizeny";

export interface DayScheduleItem {
  timeSlot: string;
  task: string;
  advice: string;
  adviceType: "doporucuji_dnes" | "zvazit_odlozeni";
}

export interface DayCheckResponse {
  workloadLevel: WorkloadLevel;
  overallVerdict: string;
  schedule: DayScheduleItem[];
  gentleTip: string;
}

export interface SavedResourceItem {
  title: string;
  detail: string;
  extra?: string;
}

export interface SavedResource {
  id: string;
  kind: "steps" | "day-check";
  title: string;
  summary: string;
  context: string;
  items: SavedResourceItem[];
  createdAt: number;
}

export interface InterviewMessage {
  role: "user" | "assistant";
  text: string;
  steps?: InterviewFocusItem[];
}

export interface InterviewFocusItem {
  title: string;
  detail: string;
  estimatedMinutes: string;
}

export interface InterviewSummary {
  unclearOrHardest: string;
  ignoreFirst15Min: string[];
  focusNow: InterviewFocusItem[];
}

export interface InterviewApiResponse {
  reply: string;
  readyForSummary: boolean;
  steps?: InterviewFocusItem[];
  summary?: InterviewSummary;
}

export interface InterviewSession {
  id: string;
  title: string;
  taskStructure: string;
  messages: InterviewMessage[];
  completed: boolean;
  targetDate: string;
  summary?: InterviewSummary;
  createdAt: number;
  updatedAt: number;
}

export interface StarterSession {
  id: string;
  task: string;
  availableTime: string;
  energy: EnergyLevel;
  obstacle: string;
  encouragement: string;
  steps: MicroStep[];
  round: number;
  targetDate: string;
  completed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DayCheckSession {
  id: string;
  title: string;
  tasksText: string;
  capacity: string;
  result: DayCheckResponse;
  userVerdict?: string | null;
  itemChoices?: Record<string, "today" | "later">;
  createdAt: number;
  updatedAt: number;
}

export function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getTomorrowDateString(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const year = tomorrow.getFullYear();
  const month = String(tomorrow.getMonth() + 1).padStart(2, "0");
  const day = String(tomorrow.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
