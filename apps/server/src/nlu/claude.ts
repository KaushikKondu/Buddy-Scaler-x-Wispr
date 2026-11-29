import Anthropic from "@anthropic-ai/sdk";
import type { ParsedIntent } from "@buddy/shared";
import { normalize, numbersAreGrounded } from "@buddy/nlu";
import { z } from "zod";

const intentSchema = z.object({
  action: z.enum(["BUY", "SELL", "MODIFY", "CANCEL", "EXIT", "SET_SL", "QUERY"]).optional(),
  instrumentText: z.string().optional(),
  strike: z.number().optional(),
  optionType: z.enum(["CE", "PE"]).optional(),
  kind: z.enum(["EQ", "FUT", "OPT", "ETF"]).optional(),
  expiryText: z.string().optional(),
  quantity: z.number().optional(),
  unit: z.enum(["SHARES", "LOTS", "RUPEES"]).optional(),
  price: z.number().optional(),
  orderType: z.enum(["MARKET", "LIMIT"]).optional(),
  product: z.enum(["MIS", "CNC", "NRML"]).optional(),
  slTrigger: z.number().optional(),
  slToCost: z.boolean().optional(),
  fraction: z.number().optional(),
  reference: z.boolean().optional(),
  query: z.enum(["PNL", "MARGIN", "POSITIONS", "ORDERS"]).optional(),
  understood: z.boolean(),
});

const SYSTEM = `You convert an Indian trader's spoken command (English or Hinglish, already transcribed) into a structured trading intent by calling the extract_intent tool.
Rules:
- Only fill fields the trader actually said. Never invent numbers, symbols or expiries.
- Hinglish: "le lo/kharido" = BUY, "becho" = SELL, "nikal do/exit/square off" = EXIT, "aadha" = fraction 0.5, "cost pe" = slToCost.
- "lots" -> unit LOTS, "quantity/shares" -> unit SHARES, "rupees/worth" -> unit RUPEES.
- instrumentText is the instrument as spoken, e.g. "nifty", "reliance", "bank nifty".
- References like "it", "that", "isko" set reference=true.
- If it is not a trading command, set understood=false.
You only extract; you never decide risk and never place orders.`;

/** LLM fallback, used only when the local rules fail. Returns null on any doubt. */
export class ClaudeFallback {
  private client: Anthropic | undefined;
  constructor(apiKey: string | undefined, private model: string) {
    if (apiKey) this.client = new Anthropic({ apiKey, timeout: 3000, maxRetries: 0 });
  }
  get ready() { return this.client !== undefined; }

  async parse(transcript: string, contextSummary: string): Promise<ParsedIntent | null> {
    if (!this.client) return null;
    try {
      const res = await this.client.messages.create({
        model: this.model, max_tokens: 300, temperature: 0, system: SYSTEM,
        tools: [{ name: "extract_intent", description: "Return the structured trading intent.", input_schema: {
          type: "object", properties: {
            action: { type: "string", enum: ["BUY", "SELL", "MODIFY", "CANCEL", "EXIT", "SET_SL", "QUERY"] },
            instrumentText: { type: "string" }, strike: { type: "number" }, optionType: { type: "string", enum: ["CE", "PE"] },
            kind: { type: "string", enum: ["EQ", "FUT", "OPT", "ETF"] }, expiryText: { type: "string" }, quantity: { type: "number" },
            unit: { type: "string", enum: ["SHARES", "LOTS", "RUPEES"] }, price: { type: "number" }, orderType: { type: "string", enum: ["MARKET", "LIMIT"] },
            product: { type: "string", enum: ["MIS", "CNC", "NRML"] }, slTrigger: { type: "number" }, slToCost: { type: "boolean" },
            fraction: { type: "number" }, reference: { type: "boolean" }, query: { type: "string", enum: ["PNL", "MARGIN", "POSITIONS", "ORDERS"] },
            understood: { type: "boolean" },
          }, required: ["understood"] } }],
        tool_choice: { type: "tool", name: "extract_intent" },
        messages: [{ role: "user", content: `Context: ${contextSummary}\nTranscript: ${transcript}` }],
      });
      const block = res.content.find((c) => c.type === "tool_use");
      if (!block || block.type !== "tool_use") return null;
      return toIntent(block.input, transcript);
    } catch {
      return null;
    }
  }
}

/** Validates the model's output and applies the grounding guardrail. Exported for tests. */
export function toIntent(input: unknown, transcript: string): ParsedIntent | null {
  const parsed = intentSchema.safeParse(input);
  if (!parsed.success || !parsed.data.understood) return null;
  const { understood: _u, ...fields } = parsed.data;
  const spoken = normalize(transcript).numbers;
  const intent: ParsedIntent = { ...fields, numbers: spoken, source: "CLAUDE", raw: transcript };
  if (!numbersAreGrounded(intent, spoken)) return null; // a number the trader never said: reject
  return intent;
}
