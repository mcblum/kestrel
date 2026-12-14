// The two factories Kestrel names itself (Factories design, section 16; decided 2026-12-11), worded once. Pure and
// browser-safe; a module of its own so the agents' and the workflows' books can name them without importing the
// factories' book, which imports theirs.

/** The built-in factory: defined in code, owns the built-in workflows (the pull request workflow), never in the book. */
export const NEST_ID = 'nest';
/** Its name, the one place it is said (Matt: "Let's call the factory something cute like the Bird's Nest or Nest"). */
export const NEST_NAME = 'The Nest';

/**
 * The factory the agents and workflows made before factories existed are put in, once (`adoptionOf` in
 * account-factories.ts). Its id is fixed, so two computers that both put them there make the same factory, and a record
 * written before (an agent or workflow with no factory) is read as in it.
 */
export const MY_FACTORY_ID = 'my-factory';
export const MY_FACTORY_NAME = 'My factory';

/** Why The Nest is not changed or deleted, and takes no agents or workflows of the user's. */
export const NEST_REFUSAL = `${NEST_NAME} is built into Kestrel: it cannot be changed or deleted, and it has no agents, workflows, projects or foreman of your own. Make a factory of your own for those.`;
