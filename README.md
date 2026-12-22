# MetaPlan

**GenAI Scaffolding as Metacognitive Support in Task Management for University Students with ADHD**

Zihao Zhu, Xiaoyu Zhang, Yu Xu, Yuhan Luo · City University of Hong Kong

[Project Page](https://lumia-zhu.github.io/projects/chi2027-metaplan/) · [Paper on arXiv](https://arxiv.org/abs/2612.33599) · [ACM DOI](https://doi.org/10.1145/3856830.3876331) · [Design and prompts](docs/design.md) · [Privacy](docs/privacy.md) · [Cite](#citation)

MetaPlan is a Windows desktop research prototype. A student might start with “read the paper,” choose a first action, pause when they get stuck, then return to their activity timeline to reflect on what helped. At each stage, the student decides what to try.

| Stage | Try it in the app |
| --- | --- |
| Task initiation | Write a task, start it in the widget, then choose a suggested first step, type your own or skip it. |
| Task execution | Select **Feeling Stuck**, describe the obstacle and explore a way to continue. |
| Reflection | Open **Reflect** and compare the day and week views. Explore patterns with the optional assistant. |

This is the English desktop edition of MetaPlan. It runs without a research account and uses a separate local workspace. It contains no participant dataset. The paper describes the field study. This edition is for exploring the design and developing extensions.

## Try the offline demo

Use Windows x64, Node.js 24 and npm. From a terminal in the repository root, run

```sh
npm ci
npm run demo
```

The demo creates 14 days of **synthetic** tasks, activity records and moods on first launch. Replies are scripted. The demo needs no account or model credentials. Try **Reflect** first, then return to the list and start a task. Changes to the sample workspace stay in the demo folder between launches.

## Use your own tasks

Quit the demo from the tray. Run `npm start` after the demo build, or build and launch a personal workspace from scratch with

```sh
npm run build
npm start
```

The first daily check-in asks for a mood rating. The note is optional. Type a task and press Enter. Select **Use desktop widget** to switch to the compact view. Closing the window hides it in the tray. Choose **Quit** in the tray menu to exit.

| Mode | Data | Model requests |
| --- | --- | --- |
| Local (default) | Personal workspace | Off. Fixed suggestions, task tools and charts work locally. |
| Demo | Separate sample workspace | Simulated on this device |
| AI | Personal workspace | Sent to your configured provider |

### Optional AI

Open **Settings → AI & Privacy** in the task list. Select **Doubao** or **OpenAI-compatible**, check the complete Chat Completions endpoint, enter a key and choose your model ID. An optional smaller model handles first steps, summary extraction and follow-up suggestions. Leave it blank to reuse the chat model.

Use a provider you trust. The app expects Bearer authentication and a Chat Completions endpoint ending in `/chat/completions` with streaming and non-streaming support. Some models require different request parameters. Saving AI mode can start background requests and incur provider fees. [Review the data flow](docs/privacy.md) before enabling it.

Computer activity recording is a separate opt-in. Personal and demo storage are independent. The public app does not use the study backend.

## Development

```sh
npm run dev
npm run typecheck
npm test
npm run build
npm run test:e2e
```

The Electron tests use temporary profiles. They exercise the built app, so rebuild after source changes. The Windows workflow runs these checks on pushes and pull requests. `npm run build:win` is available for maintainers testing a local Windows package. Review dependency and redistribution notices before distributing binaries.

## Citation

If you build on MetaPlan, please cite the paper. The [citation file](CITATION.cff) includes the authors in publication order.

```bibtex
@inproceedings{zhu2027metaplan,
  author    = {Zhu, Zihao and Zhang, Xiaoyu and Xu, Yu and Luo, Yuhan},
  title     = {{MetaPlan}: {GenAI} Scaffolding as Metacognitive Support in Task Management for University Students with {ADHD}},
  booktitle = {Proceedings of the 2027 CHI Conference on Human Factors in Computing Systems},
  year      = {2027},
  doi       = {10.1145/3856830.3876331},
  eprint    = {2612.33599},
  archivePrefix = {arXiv}
}
```

## Acknowledgments

We thank the participants for their time and contributions and the reviewers for their feedback. This research was supported by City University of Hong Kong (project no. 7020106).

## License

[MIT](LICENSE) · Copyright © 2026 Zihao Zhu. See [third-party notices](NOTICE.md).
