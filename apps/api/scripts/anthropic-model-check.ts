// Verifies the configured Anthropic model through the official Models API (no tokens spent).
// Reads ANTHROPIC_API_KEY from the environment; never prints it.
import Anthropic from "@anthropic-ai/sdk";

const id = process.argv[2] ?? "claude-haiku-5-5";
const client = new Anthropic({ maxRetries: 0 });
const m = await client.models.retrieve(id);
console.log(JSON.stringify({ id: m.id, display_name: m.display_name, max_input_tokens: (m as { max_input_tokens?: number }).max_input_tokens, max_tokens: (m as { max_tokens?: number }).max_tokens, capabilities: (m as { capabilities?: unknown }).capabilities }, null, 1));
