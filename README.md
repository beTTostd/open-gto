# Open GTO

Estudo de poker de torneio (Texas Hold'em, 8 jogadores) no navegador: ranges pré-flop, solver pós-flop e treino. Sem conta, sem servidor e sem limite de uso.

![Pré-flop: tabela de mãos do BTN contra o raise do CO, com a mesa e as frequências de cada ação](docs/pre-flop.png)

```bash
npm install
npm run dev
```

`npm run build` gera `dist/`, que funciona em qualquer hospedagem de arquivos estáticos. `npm test` roda os testes do motor e das soluções.

## O que cada aba faz

- **Pré-flop**: escolha o stack (10 a 100 bb) e siga a ação da mesa. A tabela mostra a frequência e o EV de cada mão. Potes de dois jogadores podem ir direto para o solver.
- **Pós-flop**: monte board, ranges, pote e tamanhos de aposta. O cálculo roda nos núcleos do seu computador e pode ser consultado enquanto refina.
- **Treino**: responda decisões e veja quanto cada erro custa. O placar fica salvo no navegador.

A tecla espaço dá fold em qualquer aba.

![Pós-flop: river resolvido, com a estratégia do BB e o detalhe de cada combo](docs/pos-flop.png)

![Treino: decisão respondida, com a frequência e o EV de cada ação](docs/treino.png)

Funciona também no celular:

<p>
  <img src="docs/celular-pre-flop.png" width="32%" alt="Pré-flop no celular">
  <img src="docs/celular-pos-flop.png" width="32%" alt="Pós-flop no celular">
  <img src="docs/celular-treino.png" width="32%" alt="Treino no celular">
</p>

## O que é exato e o que é aproximado

- **Pós-flop**: equilíbrio calculado por Discounted CFR para os tamanhos de aposta escolhidos. A tela mostra o erro restante em % do pote.
- **All-in pré-flop**: usa a equity real entre as mãos.
- **Pré-flop que vai para o flop**: aproximação. O valor de cada mão vem da equity mais um ajuste medido em 26 a 52 flops resolvidos com uma árvore de apostas simples. Diferenças de EV abaixo de uns 0,3 bb não são confiáveis.
- **BTN contra BB com stack fundo provavelmente sai largo demais**: a 100 bb o BTN abre mais de 60% das mãos e o BB quase não folda, por margens de centésimos de bb. Trate as mãos piores desses ranges como duvidosas.
- **Spots pré-flop raros são menos precisos**: as soluções vêm de simulação, e quanto mais raro o spot e maior o pote, maior o ruído do EV. Linhas que acontecem em menos de 3 a cada 10.000 mãos ficam de fora.
- A árvore pré-flop é reduzida: um tamanho por raise, no máximo um cold call fora dos blinds e limp só do SB.
- Os EVs são em fichas, sem ICM.
- Potes com três ou mais jogadores no flop não são resolvidos.

## Gerar as soluções de novo

Na ordem, com todos os núcleos em uso:

```bash
node scripts/equity169.ts
node scripts/calibrate.ts 7
node scripts/calibrate.ts 11
node scripts/solve-preflop.ts 10 30 20
node scripts/solve-preflop.ts 15 30 25
node scripts/solve-preflop.ts 20 35 30
node scripts/solve-preflop.ts 30 45 35
node scripts/solve-preflop.ts 40 45 35
node scripts/solve-preflop.ts 60 55 40
node scripts/solve-preflop.ts 100 60 40
```

`calibrate.ts` soma amostras a `scripts/realization-samples.json`; apague esse arquivo para começar do zero. Leva cerca de 10 minutos por execução. Em `solve-preflop.ts`, os números são stack, segundos de treino e segundos de avaliação; menos tempo dá EVs mais ruidosos.

`node scripts/bench.ts` mede o custo de uma iteração do solver pós-flop.
