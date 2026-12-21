import { makePandoraBody } from './pandora/body-v7.ts';
import { PayloadSchema } from './pandora/schemas.ts';

const { workflow } = T3;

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
  makePandoraBody()
);
