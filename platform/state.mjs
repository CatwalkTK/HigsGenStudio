import { randomUUID } from 'node:crypto';

export const COLLECTIONS = [
  'organizations',
  'memberships',
  'workspaces',
  'productions',
  'sequences',
  'scenes',
  'shots',
  'takes',
  'assets',
  'castProfiles',
  'locations',
  'approvals',
  'jobs',
  'cinemaExecutions',
  'executionTasks',
];

export const now = () => new Date().toISOString();

export const makeId = (prefix) => `${prefix}_${randomUUID()}`;

export const emptyState = () => {
  const createdAt = now();
  return {
    version: 4,
    revision: 0,
    createdAt,
    updatedAt: createdAt,
    ...Object.fromEntries(COLLECTIONS.map((collection) => [collection, []])),
  };
};

export const normalizeState = (value) => {
  const state = value && typeof value === 'object' ? structuredClone(value) : emptyState();
  state.version = 4;
  state.revision = Number.isSafeInteger(state.revision) ? state.revision : 0;
  state.createdAt ||= now();
  state.updatedAt ||= state.createdAt;
  for (const collection of COLLECTIONS) {
    if (!Array.isArray(state[collection])) state[collection] = [];
  }
  return state;
};

export const entity = (id, fields = {}) => {
  const timestamp = now();
  return { id, ...fields, createdAt: fields.createdAt ?? timestamp, updatedAt: timestamp };
};

export const upsert = (state, collection, item) => {
  if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
  const index = state[collection].findIndex((candidate) => candidate.id === item.id);
  if (index < 0) state[collection].push(item);
  else state[collection][index] = {
    ...state[collection][index],
    ...item,
    createdAt: state[collection][index].createdAt,
    updatedAt: now(),
  };
  return state[collection].find((candidate) => candidate.id === item.id);
};
