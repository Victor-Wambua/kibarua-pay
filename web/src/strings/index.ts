import { core } from './core.ts';
import { manage } from './manage.ts';
import { muster } from './muster.ts';
import { pay } from './pay.ts';

/** Every word on screen. The screens read from here; none of them has copy of its own. */
export const S = { ...core, muster, manage, pay };
