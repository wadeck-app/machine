import React from 'react';
import { Badge, type TableColumn } from '@wadeck-app/dsl-ui';
import { actorHue } from '../lib/actorSample.js';
import type { TableRow } from '../lib/requestsTableRows.js';

// What a sample row with an actor shows (MACH-329): its cells (ActorCommandCell), its open row (ActorDetails) and the look-alike of its Allow (ActorAllow). Nothing here signs or calls the backend.

/** The "Actor" column, the only place of a row that names the actor; empty on the real requests. */
export const ACTOR_COLUMN: TableColumn<TableRow> = {
  key: 'actor',
  label: 'Actor',
  nowrap: true,
  render: (r) => (r.sample === undefined ? null : <Badge label={r.sample.actor} hue={actorHue(r.sample.actor)} />),
};
