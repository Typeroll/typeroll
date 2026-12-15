// Validates a build's complete static output in a process of its own. The
// build process still holds the frozen publication and the render cache, so
// validating there made a large site run out of memory after every page was
// rendered. This process reads only its input file and one page at a time.
// Usage: node scripts/validate.mjs <input.json> <report.json>
import fs from 'node:fs/promises';
import { validatePublicationDirectory } from '../packages/site-template/src/lib/publication-validation.mjs';

const [inputFile, reportFile] = process.argv.slice(2);
if (!inputFile || !reportFile) throw new Error('Usage: validate.mjs <input.json> <report.json>');
const { dist, options } = JSON.parse(await fs.readFile(inputFile, 'utf8'));
const report = await validatePublicationDirectory(dist, options);
await fs.writeFile(reportFile, JSON.stringify(report));
