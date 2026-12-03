import { join } from "node:path";

/** Dossiers de stockage LOCAL (développement). En production, le stockage est PostgreSQL : voir `stores.ts`. */
export const DEFAULT_SCREENSHOT_DIR = join(process.cwd(), ".data", "screenshots");
export const DEFAULT_DEMO_DIR = join(process.cwd(), ".data", "demos");
export const DEFAULT_BUILDER_SHOT_DIR = join(process.cwd(), ".data", "builder-shots");
