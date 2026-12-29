// Each route's middleware chain, in order. Validation and authentication happen here;
// services perform the action using c.locals and c.body.
import type { Middleware } from '../../types/_interface.ts';
import corsMD from './header/corsMD.ts';
import limitRequestMD from './header/limitRequestMD.ts';
import requireAuthMD from './header/requireAuthMD.ts';
import parseJsonBodyMD, { parseOptionalJsonBodyMD } from './body/parseJsonBodyMD.ts';

const globalMD: Middleware[] = [corsMD, limitRequestMD];
const publicMD: Middleware[] = [];
const jsonBodyMD: Middleware[] = [parseJsonBodyMD];
const optionalJsonBodyMD: Middleware[] = [parseOptionalJsonBodyMD];
const authMD: Middleware[] = [requireAuthMD];
const authJsonMD: Middleware[] = [requireAuthMD, parseJsonBodyMD];
const authOptionalJsonMD: Middleware[] = [requireAuthMD, parseOptionalJsonBodyMD];

const routeMD = {
  globalMD,
  publicMD,
  jsonBodyMD,
  optionalJsonBodyMD,
  authMD,
  authJsonMD,
  authOptionalJsonMD,
};

export default routeMD;
