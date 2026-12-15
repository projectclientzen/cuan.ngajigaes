import { getEnv } from "../env";
import { createDemoRepository } from "./demo";
import { createLiveRepository } from "./live";
import type { Repository } from "./types";

let repo: Repository | undefined;

/** demo dan test memakai data sintetis terisolasi; live memakai konektor nyata. */
export function getRepository(): Repository {
  return (repo ??= getEnv().mode === "live" ? createLiveRepository() : createDemoRepository());
}

export type { Repository } from "./types";
