// Writes PRIVACY.md from the service list the app itself shows.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderPrivacyDoc } from '../src/state/networkServices';

const out = fileURLToPath(new URL('../../PRIVACY.md', import.meta.url));
writeFileSync(out, renderPrivacyDoc());
console.log(`wrote ${out}`);
