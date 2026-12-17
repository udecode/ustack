import { PayloadSchema } from './pandora/schemas.ts';
import { makePandoraBody } from './pandora/body-v6.ts';
import { makePandoraV7Body } from './pandora/body-v7.ts';

const { workflow } = T3;

workflow(
  'pandora',
  {
    version: 1,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(1)
);

workflow(
  'pandora',
  {
    version: 2,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(2)
);

workflow(
  'pandora',
  {
    version: 3,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(3)
);

workflow(
  'pandora',
  {
    version: 4,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(4)
);

workflow(
  'pandora',
  {
    version: 5,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(5)
);

workflow(
  'pandora',
  {
    version: 6,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraBody(6)
);

workflow(
  'pandora',
  {
    version: 7,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
      'stall-pivot': 'Pandora sustained-plateau pivot',
    },
  },
  makePandoraV7Body(7)
);

workflow(
  'pandora',
  {
    version: 8,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraV7Body(8)
);

workflow(
  'pandora',
  {
    version: 9,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraV7Body(9)
);

export default workflow(
  'pandora',
  {
    version: 10,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
      'stall-pivot': 'Pandora sustained-plateau pivot',
      'land-blocked': 'Pandora blocked milestone landing',
    },
  },
  makePandoraV7Body(10)
);
