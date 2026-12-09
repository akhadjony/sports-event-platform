import { z } from 'zod';
import { SPORT_KEYS } from '../../domain/sport/sport-registry.js';
import { enumOf } from './common.js';

export const SportListSchema = z
  .object({
    data: z.array(
      z
        .object({ key: enumOf(SPORT_KEYS), name: z.string(), allowsDraw: z.boolean() })
        .meta({ id: 'Sport' }),
    ),
  })
  .meta({ id: 'SportList' });
