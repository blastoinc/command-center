import program, { profile } from "#blasto-program";
import bridge from "../../shared/blasto.js";

// The shared control plane uses the same bundled module as the Worker.
bridge.bind(program);

export function invoke(op: string, input = "") {
  return bridge.line(program, op, input);
}

export function invokeProfile(op: "route" | "preference" | "result", first: string, second = "") {
  return bridge.line(profile, op, first, second);
}

/** One decision by the Blasto program. Throws an error with the status that it returns, or
 * with status 503 if the program stops or its answer does not have the shape in shared/answers.js. */
export function decide<T = any>(op: string, facts: unknown): T {
  return bridge.decide(op, facts) as T;
}

/** A startup or adapter setting. Throws the message that the program returns. */
export function configure<T = any>(op: string, facts: unknown): T {
  const answer = decide(op, facts);
  if (answer.error) throw new Error(answer.error);
  return answer as T;
}

export type Reply = { status: number; body: unknown };
/** A step either names what to do next or is the finished reply. */
export const isReply = (step: unknown): step is Reply =>
  step !== null && typeof step === "object" && "status" in step && "body" in step;

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
export const send = ({ status, body }: Reply) => json(body, status);
/** Names and limits that the program defines. */
export const names = () => bridge.catalog();
