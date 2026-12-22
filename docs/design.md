# From the paper to the implementation

The links below point at the runtime code. Search for each function name in [ai.ts](../src/renderer/src/services/ai.ts) to inspect its instructions, context and output constraints together. Model inputs contain placeholders that the app fills when it runs.

| Paper topic | User interaction | Main implementation |
| --- | --- | --- |
| Task initiation | The user chooses, edits or skips a first step. | [StandbyWidget](../src/renderer/src/components/StandbyWidget.tsx), [matching and fallback](../src/renderer/src/services/startup-memory.ts), `generateMicroActions` |
| Task execution | The user reports an obstacle. The assistant chooses a response strategy. | [WidgetView](../src/renderer/src/components/WidgetView.tsx), [reason retrieval](../src/renderer/src/services/stuck-reasons.ts), `classifyStuckReason`, `classifyStuckResponseMode`, `buildStuckChatSystemPrompt` |
| Reflection | The user reads charts and explores patterns through dialogue. | [ReflectionView](../src/renderer/src/components/ReflectionView.tsx), [ReflectionChat](../src/renderer/src/components/ReflectionChat.tsx), `buildReflectionSystemPrompt`, `buildWeeklyReflectionSystemPrompt`, `generateSuggestions` |
| Memory | The app keeps prior first steps, obstacles and selected reflection insights. | [Memory manager](../src/renderer/src/services/memory-manager.ts), [retry handling](../src/renderer/src/services/reflection-memory.ts), `extractMemoryFromChat` |
| Implementation and model settings | The main process applies the chosen provider and model settings. | [Provider presets](../src/shared/settings.ts), [request handling](../src/main/preferences.ts), [simulated responses](../src/main/demo.ts) |

## Data flow

```mermaid
flowchart LR
  UI["Task list, widget and review"] --> IPC["Preload bridge"]
  IPC --> Main["Electron main process"]
  Main --> Files["Local workspace"]
  Main --> Mode{"Assistant mode"}
  Mode -->|Local| Off["No model request"]
  Mode -->|Demo| Mock["Scripted response"]
  Mode -->|AI| Provider["Configured Chat Completions provider"]
```

[Tracker types](../src/renderer/src/services/tracker/types.ts) define the event schema for this release. [Daily and weekly summaries](../src/renderer/src/services/tracker/summary.ts) assemble the timeline and context. The sample records illustrate interactions and are unsuitable for estimating study outcomes.

For a local experiment, start with a synthetic task and inspect how `mergeStartupSuggestions` prioritizes the visible options. Change the sorting rule, run the [interaction tests](../src/renderer/src/services/__tests__/interaction.test.ts), then compare the result in the demo. A prompt change needs an actual model to evaluate because the demo uses fixed replies.
