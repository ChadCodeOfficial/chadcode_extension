// Chad's Media Viewer program, run by Bun. It talks with Chad over
// stdin/stdout; what it logs goes to stderr (the plugin's Output channel).
import { createPlugin } from '../vendor/plugin-sdk/index.ts';
import { installViewer } from '../src/viewer.ts';
import pkg from '../package.json' with { type: 'json' };

const plugin = createPlugin({ name: 'media-viewer', version: pkg.version, listen: false });
installViewer(plugin);
plugin.listen();
