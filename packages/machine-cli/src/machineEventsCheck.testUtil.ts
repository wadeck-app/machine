import { expect } from 'vitest';
import { machineEventDeclarations, type MachineEvent } from '@wadeck-app/machine-core';

/** Ties a payload really produced by the code to the declaration sent to the queue: same names, no field missing or added, same JSON types. */
export function expectDeclaredPayload(event: MachineEvent): void {
  const declaration = machineEventDeclarations.find((d) => d.name === event.name);
  if (declaration === undefined) {
    throw new Error(`${event.name} is not in machineEventDeclarations: declare it (packages/machine-core/src/machineEvents.ts)`);
  }
  const properties = (declaration.schema as { properties: Record<string, { type: string | string[] }> }).properties;
  const payload = event.payload as unknown as Record<string, unknown>;
  expect(Object.keys(payload).sort(), `${event.name}: payload fields vs declared schema`).toEqual(Object.keys(properties).sort());
  for (const [key, spec] of Object.entries(properties)) {
    const types = Array.isArray(spec.type) ? spec.type : [spec.type];
    const value = payload[key];
    const actual = value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;
    expect(types, `${event.name}.${key} is a ${actual}`).toContain(actual);
  }
}
