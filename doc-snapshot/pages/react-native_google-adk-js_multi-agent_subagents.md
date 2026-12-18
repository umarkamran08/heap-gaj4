# Sub-Agents

> Decompose work across multiple specialized agents with a visible delegation log.

> **Not available for ADK JS yet.** The code on this page comes from the showcase's `subagents` demo, and ADK JS doesn't have it yet. See this page for [CopilotKit's Built-in Agent](/react-native/multi-agent/subagents), [LangChain (Python)](/react-native/langgraph-python/multi-agent/subagents), [LangChain (JavaScript)](/react-native/langgraph-typescript/multi-agent/subagents).

## What is this? [#what-is-this]

Sub-agents are the canonical multi-agent pattern: a top-level
**supervisor** LLM orchestrates one or more specialized **sub-agents**
by exposing each of them as a tool. The supervisor decides what to
delegate, the sub-agents do their narrow job, and their results flow
back up to the supervisor's next step.

This is fundamentally the same shape as tool-calling, but each "tool"
is itself a full-blown agent with its own system prompt and (often) its
own tools, memory, and model.

## When should I use this? [#when-should-i-use-this]

Reach for sub-agents when a task has distinct specialized sub-tasks
that each benefit from their own focus:

- **Research → Write → Critique** pipelines, where each stage needs a
  different system prompt and temperature.
- **Router + specialists**, where one agent classifies the request and
  dispatches to the right expert.
- **Divide-and-conquer**, for any problem that fits cleanly into parallel
  or sequential sub-problems.

The example below uses the Research → Write → Critique shape as the
canonical example.

## Setting up sub-agents [#setting-up-sub-agents]

ADK JS has no live demo on these pages yet, so the demo code below does not
show for it. The steps below carry the code.

<Steps>
  <Step>
    ### Expose each sub-agent as a tool

    In ADK, `AgentTool` turns an agent into a tool: the supervisor calls it
    with a request, the sub-agent runs on its own, and its final answer comes
    back as the tool result. An `afterToolCallback` on the supervisor
    records each delegation in the `delegations` slot of shared state, keyed
    by the tool call id, so the UI can render a live log:

    ```ts title="app/api/copilotkit/[[...slug]]/route.ts"
    import { randomUUID } from "node:crypto";
    import { Agent, AgentTool } from "@google/adk";

    const researchAgent = new Agent({
      name: "research_agent",
      model: "gemini-3.8-flash",
      description: "Gathers three to five key facts about a topic.",
      instruction: "Return three to five short, factual bullet points about the request.",
    });

    const writingAgent = new Agent({
      name: "writing_agent",
      model: "gemini-3.8-flash",
      description: "Writes a short paragraph from a brief and facts.",
      instruction: "Write one clear paragraph from the facts in the request.",
    });

    const critiqueAgent = new Agent({
      name: "critique_agent",
      model: "gemini-3.8-flash",
      description: "Reviews a draft and suggests two improvements.",
      instruction: "Suggest two concrete improvements to the draft in the request.",
    });

    type Delegation = { id: string; agent: string; task: string; result: string };

    const agent = new Agent({
      name: "supervisor",
      model: "gemini-3.8-flash",
      instruction: `You coordinate three sub-agents. For a writing request, call
    research_agent, then writing_agent with the facts, then critique_agent with
    the draft. Then give the user the final text.`,
      tools: [
        new AgentTool({ agent: researchAgent }),
        new AgentTool({ agent: writingAgent }),
        new AgentTool({ agent: critiqueAgent }),
      ],
      afterToolCallback: ({ tool, args, context, response }) => {
        const id = context.functionCallId ?? randomUUID();
        const log = context.state.get<Delegation[]>("delegations") ?? [];
        context.state.set("delegations", [
          ...log.filter((entry) => entry.id !== id),
          {
            id,
            agent: tool.name,
            task: String(args.request ?? ""),
            result: String(response.result ?? ""),
          },
        ]);
        return undefined;
      },
    });
    ```

    Register `agent` with `ADKJSAgent`, as in the
    [quickstart](/google-adk-js/quickstart). Each write reaches the UI as
    soon as the sub-agent returns. Because entries are merged by `id`, the
    log does not double when the client sends its state back on the next run.

  </Step>
  <Step>
    ### Render the delegation log

    ```tsx title="app/delegation-log.tsx"
    "use client";

    import { UseAgentUpdate, useAgent } from "@copilotkit/react-core/v2";

    type Delegation = { id: string; agent: string; task: string; result: string };

    export function DelegationLog() {
      const { agent } = useAgent({
        updates: [UseAgentUpdate.OnStateChanged, UseAgentUpdate.OnRunStatusChanged],
      });
      const delegations = (agent.state?.delegations as Delegation[] | undefined) ?? [];

      return (
        <ol>
          {delegations.map((d) => (
            <li key={d.id}>
              <strong>{d.agent}</strong>: {d.task}
              <p>{d.result}</p>
            </li>
          ))}
        </ol>
      );
    }
    ```

  </Step>
</Steps>

Define one agent per role, each with its own system prompt:

Each sub-agent is an isolated agent call with its own model, system
prompt, and optional tools. They don't share memory or tools with the
supervisor; the supervisor only ever sees what the sub-agent returns.

Keep sub-agent system prompts narrow and focused. The point of this pattern
is that each one does one thing well. If a sub-agent needs to know
the whole user context to do its job, that's a signal the boundary is
wrong.

## Exposing sub-agents as tools [#exposing-sub-agents-as-tools]

The supervisor delegates by calling tools. Each delegation tool is a thin
wrapper around a specialized agent call that:

1. Runs the sub-agent on the supplied `task` string.
2. Records the delegation into a `delegations` slot in [shared agent
   state](/react-native/google-adk-js/shared-state) (so the UI can render a live log). In the Built-in Agent
   example, the tool code below does not write this entry. The agent
   loop writes it: after each delegation tool result, the loop emits a
   `STATE_DELTA` event that sets `/delegations`.
3. Returns the sub-agent's final message as the tool result, which the
   supervisor sees on its next turn.

If the excerpt uses a header-forwarding helper, such as `forwardingFetch` or `HeaderForwardingMiddleware`, leave it out of your app. The showcase uses it only to send request headers to its test server.

This is where CopilotKit's shared-state channel earns its keep: the
supervisor's tool calls mutate `delegations` as they happen, and the
frontend renders every new entry live.

<Callout type="warn">
  Give every delegation a stable `id` and merge new entries by that `id`. The
  client sends its copy of shared state back as run input on every run. A slot
  that appends everything it receives, such as a LangGraph
  `Annotated[list, operator.add]` reducer, adds those entries again. Then the
  log doubles when a thread continues. The LangGraph excerpt above uses
  `operator.add`, so in your app, write a reducer that merges by `id`.
</Callout>

## Rendering a live delegation log [#rendering-a-live-delegation-log]

On the frontend, the delegation log is a reactive render of the
`delegations` slot.

To stream each sub-agent's output token by token inside its log entry, see
[State streaming](/react-native/google-adk-js/shared-state/streaming).

The log grows in real time as the supervisor delegates. The user sees each
step while it happens, not a long spinner.
