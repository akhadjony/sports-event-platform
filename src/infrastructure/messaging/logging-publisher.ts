import type { Logger } from 'pino';
import type { MessagePublisher, OutboundMessage } from '../../application/ports/outbox-relay.js';
import { Instant } from '../../domain/shared/instant.js';

/**
 * Stand-in for a message broker: writes each integration event as a structured log line. Swapping
 * in Kafka, SNS or a webhook means implementing `MessagePublisher`; the relay does not change.
 */
export class LoggingPublisher implements MessagePublisher {
  readonly #logger: Logger;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  publish(message: OutboundMessage): Promise<void> {
    this.#logger.info(
      {
        messageId: message.id,
        type: message.type,
        aggregateType: message.aggregateType,
        aggregateId: message.aggregateId,
        aggregateVersion: message.aggregateVersion,
        occurredAt: Instant.toIso(message.occurredAt),
        payload: message.payload,
      },
      'integration event',
    );
    return Promise.resolve();
  }
}
