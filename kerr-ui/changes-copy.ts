export const NO_CHECKPOINT_MESSAGE = "No checkpoint yet. The first one is taken when the agent starts a turn in this folder.";
export const NON_GIT_MESSAGE = "This folder is not a Git repo. Sessions still work here. Checkpoints and branches stay off.";

export function noCheckpointMessage(git: boolean | null): string {
  return git === false ? NON_GIT_MESSAGE : NO_CHECKPOINT_MESSAGE;
}

/** Asks the shell to open New session, where a Git project folder can be chosen; cancelling it leaves this session open. */
export const CHOOSE_PROJECT_EVENT = "kerr:choose-project";
