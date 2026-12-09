import type { Competitor } from '../domain/competitor/competitor.js';
import type { Result } from '../domain/shared/result.js';
import type { ValidationFailed } from '../domain/shared/validation.js';
import {
  createCompetitor,
  getCompetitor,
  listCompetitors,
  type CreateCompetitorInput,
  type ListCompetitorsInput,
} from './competitors/competitor-use-cases.js';
import type { CompetitorNotFound, DuplicateCompetitor, EventNotFound } from './errors.js';
import {
  createEvent,
  type CreateEventError,
  type CreateEventInput,
  type CreateEventOptions,
  type CreateEventOutput,
} from './events/create-event.js';
import {
  getEvent,
  getEventByExternalRef,
  listEvents,
  type ListEventsInput,
} from './events/event-queries.js';
import {
  transitionEvent,
  type TransitionEventError,
  type TransitionEventInput,
} from './events/transition-event.js';
import type { Clock } from './ports/clock.js';
import type { CompetitorCursor, CompetitorRepository } from './ports/competitor-repository.js';
import type { EventCursor, EventReadModel, EventView } from './ports/event-read-model.js';
import type { IdGenerator } from './ports/id-generator.js';
import type { IdempotencyStore } from './ports/idempotency-store.js';
import type { Page } from './ports/page.js';
import type { UnitOfWork } from './ports/unit-of-work.js';
import { listSports, type SportView } from './sports/list-sports.js';

export interface ApplicationDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly eventReadModel: EventReadModel;
  readonly competitors: CompetitorRepository;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * The application's public surface: every use case, with its dependencies bound. Transports (HTTP
 * today, perhaps a message consumer tomorrow) depend on this interface, never on adapters. Each
 * method's error type lists exactly the failures that use case can produce.
 */
export interface Application {
  listSports(): readonly SportView[];
  createCompetitor(
    input: CreateCompetitorInput,
  ): Promise<Result<Competitor, ValidationFailed | DuplicateCompetitor>>;
  getCompetitor(id: string): Promise<Result<Competitor, ValidationFailed | CompetitorNotFound>>;
  listCompetitors(
    input: ListCompetitorsInput,
  ): Promise<Result<Page<Competitor, CompetitorCursor>, ValidationFailed>>;
  createEvent(
    input: CreateEventInput,
    options?: CreateEventOptions,
  ): Promise<Result<CreateEventOutput, CreateEventError>>;
  getEvent(id: string): Promise<Result<EventView, ValidationFailed | EventNotFound>>;
  getEventByExternalRef(
    provider: string,
    externalId: string,
  ): Promise<Result<EventView, ValidationFailed | EventNotFound>>;
  listEvents(
    input: ListEventsInput,
  ): Promise<Result<Page<EventView, EventCursor>, ValidationFailed>>;
  transitionEvent(input: TransitionEventInput): Promise<Result<EventView, TransitionEventError>>;
}

export function createApplication(deps: ApplicationDependencies): Application {
  return {
    listSports,
    createCompetitor: (input) => createCompetitor(deps, input),
    getCompetitor: (id) => getCompetitor(deps, id),
    listCompetitors: (input) => listCompetitors(deps, input),
    createEvent: (input, options) => createEvent(deps, input, options),
    getEvent: (id) => getEvent(deps, id),
    getEventByExternalRef: (provider, externalId) =>
      getEventByExternalRef(deps, provider, externalId),
    listEvents: (input) => listEvents(deps, input),
    transitionEvent: (input) => transitionEvent(deps, input),
  };
}
