import type { Command } from "../command.js";
import { claim, newCommand } from "./agent.js";
import { login, logout } from "./auth.js";
import { connectionStringCommand, envPull } from "./connection.js";
import { init } from "./init.js";
import { projectsCreate, projectsList } from "./projects.js";

export const COMMANDS: Command[] = [
  login,
  logout,
  projectsList,
  projectsCreate,
  connectionStringCommand,
  envPull,
  init,
  newCommand,
  claim,
];
