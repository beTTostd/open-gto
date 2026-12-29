import { parseCards } from './cards.ts'

/** Flops that stand for all the others, from scripts/flops.ts. Every block of 12 is balanced on its own. */
export const FLOPS = [
  'Ac5d2c 6d6c4c Kc6d4h Jc5d3c Jc8d2h AcQd8h QcTc8d Tc9d2h Kc9d3h Qc7d5d Ac7d3c Tc9c7c',
  'Jc4c3d Ac7d6c Kc7c4d Tc6d5c AcKdJh Jc3c2c 8d8c5c AcTd6c 9c2h2d Qc8d7h Qc9d3d Kc9d4h',
  '9c4d3h 9c7c5d Tc6d2d Qc4d2c 8d8c6c Qc5c3d Tc7d3h AcKd8h JdJc7c AcQd5h KcJc4c KcJd2h',
  'QcTc5d AcTc2c 8d8c7h 9c5d2d AcTd4h Qc9d7d AcKdJd KdKc3h Jc6d4h 7c6d4d Kc3d2h Jc8d6d',
  '9c5d2h 7c6d2h 8c5d4h Kc3d2c 9d9c8h KcTd8c Jc7d4h QcJd4d Qc6c5d AcTdTc AcKc3d AcJc6c',
  'Kc9d8h KdKcJh Ac9d9c QcTc2d Qc6d2h Jc8c6d AcTd8h 5c4d4c 7c6c4d 7c3d2h AcJc9c Tc5d3d',
  'Tc7d4h 9c5d3d Qc7c3c KcQd5h AcKd3h Qc9c6d 8d8c2c KcJcTd 6c4d4c AcJd2h 8c7d5h JcTd6c',
  'AcTd3h AcJc5c 8c4d2d 9c6d4h KcJdTc Tc5d2h Jc5d3d AcQhQd 8c7d3d 9d9c7c Qc7d4c Kc6d2h',
].flatMap((block) => block.split(' ').map(parseCards))
