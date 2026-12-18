# HITL Overview

> Let your agent and your React Native users work through tasks together.

## What is this? [#what-is-this]

Human-in-the-loop (HITL) lets an agent pause mid-run to collect input, confirmation, or a choice from the user, then resume with that answer folded back into its reasoning. It turns an autonomous workflow into a collaborative one: the agent keeps its context, and the user keeps the steering wheel.

<video
  src="https://cdn.copilotkit.ai/docs/copilotkit/images/coagents/human-in-the-loop-example.mp4"
  className="rounded-lg shadow-xl"
  loop
  playsInline
  controls
  autoPlay
  muted
/>

## When should I use this? [#when-should-i-use-this]

Use HITL when you need:

- **Quality control**: a human gate at high-stakes decision points.
- **Missing input**: the agent needs a value only the user knows, such as a meeting time.
- **Risky actions**: the agent must get a yes before it sends, pays, or deletes.
- **Expert input**: the user supplies knowledge the model lacks.

## Two patterns for HITL in CopilotKit [#two-patterns-for-hitl-in-copilotkit]

CopilotKit has two ways to pause an agent turn and ask the user something. They look alike from the outside (the chat pauses, your component appears, the user answers, the run resumes), but they're wired differently on the backend.

| Pattern | Who decides to pause? | Backend surface |
| --- | --- | --- |
| `useHumanInTheLoop` | The **LLM**, by calling a tool your app registered | A frontend-only tool (schema + `render`) |
| `useInterrupt` | Your **agent code**, at a step that must stop for a person | An interrupt your agent emits, for example LangGraph `interrupt()` or Mastra `suspend()` |

**Pick `useHumanInTheLoop`** when the model decides to ask the user, and you want the question to appear in the normal tool-call flow.

**Pick `useInterrupt`** when the pause is a checkpoint in your agent code: that code path always needs a human answer, and the server-side contract is an interrupt. On the Built-in Agent, interrupts are temporarily unavailable, so use `useHumanInTheLoop` there.

ADK JS supports both patterns. A `useHumanInTheLoop` tool is a frontend
tool, so it reaches your agent with no backend change. For `useInterrupt`,
the agent pauses itself: ADK's `requestInputTool` asks the user for a value,
and a tool with `requireConfirmation` asks for approval before it runs.
`@ag-ui/adk-js` reports both as AG-UI interrupts and resumes ADK with the
answer. ADK JS has no live demo on these pages yet, so the steps below carry
the code.

<Steps>
  <Step>
    ### Let the model ask the user (`useHumanInTheLoop`)

    Register the tool in the browser. CopilotKit renders it when the model
    calls it, and `respond` sends the user's answer back as the tool result.
    Once the call completes, `result` holds that answer, so the card can say
    whether the user picked a time or cancelled:

    ```tsx title="app/page.tsx"
    "use client";

    import { z } from "zod";
    import { useHumanInTheLoop } from "@copilotkit/react-core/v2";

    // `result` is what `respond` sent, as a JSON string. If the run stopped
    // before the user answered, it can be an error message instead.
    function chosenLabel(result: string): string | undefined {
      try {
        return JSON.parse(result).chosen_label;
      } catch {
        return undefined;
      }
    }

    export function BookCallTool() {
      useHumanInTheLoop({
        name: "book_call",
        description: "Ask the user to pick a time for a call.",
        parameters: z.object({
          topic: z.string().describe("What the call is about"),
        }),
        render: ({ args, status, result, respond }) => {
          if (status === "complete") {
            const label = chosenLabel(result);
            return <p>{label ? `Call booked for ${label}.` : "No call booked."}</p>;
          }
          return (
            <div>
              <p>Pick a time for {args.topic ?? "the call"}:</p>
              <button onClick={() => respond?.({ chosen_label: "Tue 3 PM" })}>Tue 3 PM</button>
              <button onClick={() => respond?.({ cancelled: true })}>None of these work</button>
            </div>
          );
        },
      });
      return null;
    }
    ```

    Render `<BookCallTool />` inside your `CopilotKit` provider, and name
    `book_call` in the agent's `instruction` so the model knows when to use it.

  </Step>
  <Step>
    ### Pause the run in your agent (`useInterrupt`)

    Give the agent ADK's `requestInputTool`. When the model calls it
    (`adk_request_input`), the run stops and the client receives an
    interrupt with reason `input_required`. Its `message` is the question the
    model wrote:

    ```ts title="app/api/copilotkit/[[...slug]]/route.ts"
    import { Agent, requestInputTool } from "@google/adk";

    const agent = new Agent({
      name: "scheduler",
      model: "gemini-3.8-flash",
      instruction: `You schedule meetings.
    When the user asks to book a meeting without an exact time, call
    adk_request_input once. Its message must name the meeting topic and ask the
    user to pick a time. After the user answers, confirm the chosen_label. If the
    answer says cancelled, say the meeting was not booked.`,
      tools: [requestInputTool],
    });
    ```

  </Step>
  <Step>
    ### Handle the interrupt in your frontend

    `resolve(payload)` resumes the run. The adapter returns the payload to ADK
    as the tool's response and also adds it to the conversation, so the model
    reads the answer. `cancel()` answers `{ cancelled: true }`.

    ```tsx title="app/page.tsx"
    "use client";

    import { useInterrupt } from "@copilotkit/react-core/v2";

    const SLOTS = [
      { iso: "2026-12-08T15:00:00Z", label: "Tue 3 PM" },
      { iso: "2026-12-09T10:00:00Z", label: "Wed 10 AM" },
    ];

    export function MeetingPicker() {
      useInterrupt({
        render: ({ interrupt, resolve, cancel }) => (
          <div>
            <p>{interrupt?.message}</p>
            {SLOTS.map((slot) => (
              <button
                key={slot.iso}
                onClick={() => resolve({ chosen_time: slot.iso, chosen_label: slot.label })}
              >
                {slot.label}
              </button>
            ))}
            <button onClick={() => cancel()}>Cancel</button>
          </div>
        ),
      });
      return null;
    }
    ```

    The element renders in `<CopilotChat>` (or `CopilotSidebar`) while the run
    waits. When your app already selects an agent in its `CopilotKit`
    provider, `useInterrupt` uses that agent. Pass `agentId` only to target a
    different one.

  </Step>
  <Step>
    ### Ask before a tool runs

    Set `requireConfirmation: true` on a `FunctionTool`, and ADK pauses before
    every call to it. The interrupt has reason `confirmation`, and
    `metadata.toolName` names the tool. Its `message` is ADK's own text for
    developers, so build the prompt from the tool name instead:

    ```ts title="app/api/copilotkit/[[...slug]]/route.ts"
    import { Agent, FunctionTool } from "@google/adk";
    import { z } from "zod";

    const deleteFile = new FunctionTool({
      name: "delete_file",
      description: "Delete a file from the workspace.",
      parameters: z.object({ path: z.string() }),
      requireConfirmation: true,
      execute: ({ path }) => ({ deleted: path }),
    });

    const agent = new Agent({
      name: "file_manager",
      model: "gemini-3.8-flash",
      instruction:
        "You manage files. Use delete_file when the user asks to delete one. " +
        "If the call is rejected, tell the user the file was kept.",
      tools: [deleteFile],
    });
    ```

    Answer with `{ approved: true }` to run the tool, or `{ approved: false }`
    to reject the call. ADK then gives the model an error result instead of
    running the tool:

    ```tsx title="app/page.tsx"
    "use client";

    import { useInterrupt } from "@copilotkit/react-core/v2";

    export function ToolApproval() {
      useInterrupt({
        render: ({ interrupt, resolve }) => (
          <div>
            <p>Allow {String(interrupt?.metadata?.toolName ?? "this tool")} to run?</p>
            <button onClick={() => resolve({ approved: true })}>Approve</button>
            <button onClick={() => resolve({ approved: false })}>Reject</button>
          </div>
        ),
      });
      return null;
    }
    ```

    Use one `useInterrupt` per agent. When an agent raises both kinds, branch
    on `interrupt?.reason` (`input_required` or `confirmation`) inside a
    single `render`.

  </Step>
</Steps>

## Pattern 1: `useHumanInTheLoop` (tool-based) [#pattern-1-usehumanintheloop-tool-based]

Register a HITL tool with `useHumanInTheLoop`. When the model calls it, CopilotKit renders your component for the call. While the call is running, the component gets a `respond` callback. The agent receives the answer as the tool result and continues from there.

```tsx title="src/MeetingApproval.tsx"
import { Pressable, Text, View } from "react-native";
import { useHumanInTheLoop } from "@copilotkit/react-native/headless";
import { z } from "zod";

const SLOTS = [
  { iso: "2026-11-17T09:00:00Z", label: "Tue 9 AM" },
  { iso: "2026-11-18T14:00:00Z", label: "Wed 2 PM" },
];

export function useMeetingApproval() {
  useHumanInTheLoop({ // [!code highlight:7]
    name: "schedule_meeting",
    description: "Ask the user to pick a meeting time.",
    parameters: z.object({
      topic: z.string(),
      attendee: z.string(),
    }),
    render: ({ args, respond, result }) => (
      <View style={{ padding: 12, borderRadius: 12, backgroundColor: "#f4f4f8", gap: 8 }}>
        <Text style={{ fontWeight: "600" }}>
          Pick a time for {args.topic ?? "the meeting"}
        </Text>
        {result ? (
          <Text>Done: {result}</Text>
        ) : (
          <>
            {SLOTS.map((slot) => (
              <Pressable
                key={slot.iso}
                disabled={!respond}
                onPress={() => respond?.({ chosen_time: slot.iso, chosen_label: slot.label })}
              >
                <Text>{slot.label}</Text>
              </Pressable>
            ))}
            <Pressable disabled={!respond} onPress={() => respond?.({ cancelled: true })}>
              <Text>None of these work</Text>
            </Pressable>
          </>
        )}
      </View>
    ),
  });
}
```

`respond` is set only while the call is running. Before that, the arguments are still streaming in, and `args` can be partial. After the user answers, `result` holds the tool result as a string.

Call `useMeetingApproval()` in a component under `CopilotKitProvider`. The slots are data your app owns, so you can swap in real availability or a calendar API.

### Where the card renders [#where-the-card-renders]

The rendered `CopilotChat` and `CopilotModal` from `@copilotkit/react-native/components` draw the card in the conversation. The root `CopilotChat`, `CopilotPopup`, and `CopilotSidebar` don't draw messages, so in your own chat, render tool calls with `useRenderToolCall`. See [Headless UI](/react-native/google-adk-js/custom-look-and-feel/headless-ui).

Ask the agent to book a meeting with Alex about the launch. The card appears in the chat. Tap a slot, and the agent confirms the time you picked.

## Pattern 2: `useInterrupt` (agent-paused) [#pattern-2-useinterrupt-agent-paused]

With an interrupt, your agent code enforces the pause, for example with LangGraph's `interrupt()`:

1. A step calls `interrupt({...})`, and the run stops.
2. The app receives the payload and renders your UI.
3. The user answers, and the run resumes with the answer.

CopilotKit's `useInterrupt` hook is the render contract. The rendered `CopilotChat` from `/components` draws its element after the last message.

See the [`useInterrupt` deep dive](/react-native/google-adk-js/human-in-the-loop/useInterrupt) for the full walkthrough, including the backend and the render callback.

## Going headless [#going-headless]

Both patterns can drive UI outside the chat. For interrupts, set `renderInChat: false` and place the element that `useInterrupt` returns. For a tool-based pause, a frontend tool's Promise can drive your own app state. See the [headless interrupts guide](/react-native/google-adk-js/human-in-the-loop/headless).

<IntegrationGrid path="human-in-the-loop" />
