import { provideCrewRunner } from "./crew-runner.ts";
import { provideTryBothHost } from "./try-both.ts";
import { readSettings } from "./settings.ts";
import { markCodeThreads } from "./code-threads.ts";
import { validateBotCwd } from "../bot-cwd.ts";
import type { ModelPick } from "../../shared/kerr-crew-engine.ts";

type Bot = { modelSelection: ModelPick };
type Outcome = { ok: boolean; text: string };
type HostDependencies<B extends Bot, M extends ModelPick> = {
  findBot(id: string): B | null | undefined;
  assertBotHere(bot: B): unknown;
  checkedModelSelection(raw: unknown, current: undefined, requireAvailableModel: boolean): { ok: true; selection: M } | { ok: false; error: unknown };
  createTask(botId: string, title: string, select: false, project: undefined, opened: undefined, approval: "ask", model: M, cwd: string): { threadId: string } | null | undefined;
  turnSelection(botId: string, threadId: string): ModelPick | undefined;
  access(id: string): string | undefined;
  blockedUntil(id: string): number | null | undefined;
  startTurn(botId: string, text: string, options: { threadId: string; commsDepth: number; unattended: boolean; onSettled: (result: Outcome) => void; onDispatchError: (message: string) => void }): Promise<unknown>;
  stop(botId: string, threadId: string, cause: string): Promise<void>;
};

export function installCrewHost<B extends Bot, M extends ModelPick>(dir: string, host: HostDependencies<B, M>): void {
  const workerHost = {
    createThread(botId: string, title: string, cwd: string, model?: ModelPick) {
      const bot = host.findBot(botId);
      if (!bot) throw new Error("Crew member is missing");
      host.assertBotHere(bot);
      const folder = validateBotCwd(cwd);
      if (!folder.ok || !folder.cwd) throw new Error("Crew working folder is unavailable");
      const checked = host.checkedModelSelection(model ?? bot.modelSelection, undefined, true);
      if (!checked.ok) throw new Error(String(checked.error));
      const task = host.createTask(botId, title, false, undefined, undefined, "ask", checked.selection, folder.cwd);
      if (!task) throw new Error("Could not create crew thread");
      markCodeThreads(dir, [task.threadId]);
      return task.threadId;
    },
    run: (botId: string, threadId: string, text: string) => new Promise<Outcome>(resolve => {
      const selection = host.turnSelection(botId, threadId);
      if (!selection || (readSettings(dir).billing === "subscriptions-only" && host.access(selection.instanceId) === "api")) {
        resolve({ ok: false, text: "Crew model unavailable or metered inference disabled" });
        return;
      }
      if (host.blockedUntil(selection.instanceId)) { resolve({ ok: false, text: "Crew model is out of quota" }); return; }
      void host.startTurn(botId, text, { threadId, commsDepth: 1, unattended: true, onSettled: resolve, onDispatchError: message => resolve({ ok: false, text: message }) }).catch(error => resolve({ ok: false, text: error instanceof Error ? error.message : String(error) }));
    }),
    stop: (botId: string, threadId: string) => host.stop(botId, threadId, "Crew job cancelled"),
  };
  provideCrewRunner(dir, workerHost);
  provideTryBothHost(workerHost);
}
