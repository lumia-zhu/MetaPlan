# Third-party software

The project source is distributed under [MIT](LICENSE). Dependencies retain their own licenses. This repository contains source and a lockfile. It does not redistribute installed packages, Electron or a Windows installer.

## Direct runtime dependencies

The table lists the versions resolved in `package-lock.json` and links to the corresponding packages. Consult the license and notice files supplied with each package.

| Package | Version | License metadata |
| --- | --- | --- |
| [@dnd-kit/core](https://www.npmjs.com/package/@dnd-kit/core) | 6.3.1 | MIT |
| [@dnd-kit/modifiers](https://www.npmjs.com/package/@dnd-kit/modifiers) | 9.0.0 | MIT |
| [@dnd-kit/sortable](https://www.npmjs.com/package/@dnd-kit/sortable) | 10.0.0 | MIT |
| [@dnd-kit/utilities](https://www.npmjs.com/package/@dnd-kit/utilities) | 3.2.2 | MIT |
| [@mapbox/node-pre-gyp](https://www.npmjs.com/package/@mapbox/node-pre-gyp) | 1.0.11 | BSD-3-Clause |
| [get-windows](https://www.npmjs.com/package/get-windows) | 9.3.0 | MIT |
| [html2canvas](https://www.npmjs.com/package/html2canvas) | 1.4.1 | MIT |
| [react](https://www.npmjs.com/package/react) | 18.3.1 | MIT |
| [react-dom](https://www.npmjs.com/package/react-dom) | 18.3.1 | MIT |
| [tailwindcss-animate](https://www.npmjs.com/package/tailwindcss-animate) | 1.0.7 | MIT |

## Packaging

Before distributing a binary, review all included dependencies, native modules and their transitive dependencies. Include their applicable copyright notices, license texts and attribution files, including the Electron and Chromium notices from the distribution. Review any separate rights to visuals and paper figures before including them in a release.
