# Open GTO

Estudo de poker de torneio (Texas Hold'em, 8 jogadores) no navegador: ranges pré-flop, solver pós-flop, treino, revisão das suas mãos do PokerStars e ICM. Sem conta, sem servidor e sem limite de uso.

![Pré-flop: tabela de mãos do BTN contra o raise do CO, com a mesa e as frequências de cada ação](docs/pre-flop.png)

```bash
npm install
npm run dev
```

`npm run build` gera `dist/`, que funciona em qualquer hospedagem de arquivos estáticos. `npm test` roda os testes do motor e das soluções.

## O que cada aba faz

- **Pré-flop**: escolha o stack (10 a 100 bb) e siga a ação da mesa. A tabela mostra a frequência e o EV de cada mão. Potes de dois jogadores podem ir direto para o solver.
- **Pós-flop**: monte board, ranges, pote e tamanhos de aposta. O cálculo roda nos núcleos do seu computador e pode ser consultado enquanto refina. O botão Comparar resolve de 12 a 96 flops com os mesmos ranges e mostra em quais apostar mais.
- **Treino**: responda decisões e veja quanto cada erro custa. O placar fica salvo no navegador.
- **Mãos**: importe o histórico de torneios do PokerStars e veja quais decisões custaram mais, no pré-flop e no pós-flop. O texto é lido no próprio navegador e não é enviado a lugar nenhum.
- **ICM**: informe stacks e prêmios e veja com que mãos ir de all-in ou pagar, comparado com o jogo só por fichas.

A tecla espaço dá fold em qualquer aba.

![Pós-flop: river resolvido, com a estratégia do BB e o detalhe de cada combo](docs/pos-flop.png)

![Treino: decisão respondida, com a frequência e o EV de cada ação](docs/treino.png)

![Mãos: lista de erros de um histórico de exemplo, da mão mais cara para a mais barata](docs/maos.png)

![ICM: mãos com que o BB paga o all-in do SB em uma mesa final, com o valor de cada stack em prêmios](docs/icm.png)

Funciona também no celular:

<p>
  <img src="docs/celular-pre-flop.png" width="32%" alt="Pré-flop no celular">
  <img src="docs/celular-pos-flop.png" width="32%" alt="Pós-flop no celular">
  <img src="docs/celular-treino.png" width="32%" alt="Treino no celular">
</p>

## O que é exato e o que é aproximado

- **Pós-flop**: equilíbrio calculado por Discounted CFR para os tamanhos de aposta escolhidos. A tela mostra o erro restante em % do pote.
- **All-in pré-flop**: usa a equity real entre as mãos.
- **Pré-flop que vai para o flop**: aproximação. O valor de cada mão vem da equity mais um ajuste medido ao jogar os potes mais comuns daquele stack em 36 flops, com um tamanho de aposta por rua. Trate diferenças de EV abaixo de uns 0,2 bb como empate.
- **Calls pré-flop com gente por agir tendem a sair largos**: potes com três ou mais jogadores no flop usam os ajustes medidos em potes de dois, reduzidos conforme o número de jogadores. É uma estimativa, não uma medição.
- **10 bb ainda usa a versão anterior desse ajuste**: quase tudo nesse stack é all-in ou fold, então o efeito deve ser pequeno.
- **O tamanho do range do BTN ainda oscila com 60 bb ou mais**: entre as últimas rodadas do cálculo, a abertura a 100 bb variou de 56% a 70% das mãos, e deve estar mais larga do que o ideal. As mãos da borda valem quase o mesmo que o fold.
- **Spots pré-flop raros são menos precisos**: as soluções vêm de simulação, e quanto mais raro o spot e maior o pote, maior o ruído do EV. Linhas que acontecem em menos de 3 a cada 10.000 mãos ficam de fora.
- A árvore pré-flop é reduzida: um tamanho por raise, no máximo um cold call fora dos blinds e limp só do SB.
- Fora da aba ICM, os EVs são em fichas.
- Potes com três ou mais jogadores no flop não são resolvidos, nem na revisão de mãos.
- **Comparação de flops**: cada flop usa uma amostra de turns e rivers. Em três flops conferidos contra a solução completa, a ordem entre eles se manteve e o EV ficou a menos de 0,2 bb, mas a frequência de aposta saiu de 3 a 8 pontos acima. Serve para comparar; abra o flop para a solução completa.
- **Revisão de mãos**: compara com a solução do stack mais próximo e troca cada raise pelo tamanho mais parecido da solução. O pós-flop usa uma amostra de turns e rivers que inclui os da mão. Só lê torneios de No Limit Hold'em com o histórico em inglês.
- **ICM**: prêmios pelo modelo de Malmuth-Harville e só all-in ou fold, com no máximo dois jogadores pagando. Acima de uns 15 bb serve como guia.

## Gerar as soluções de novo

Com a maior parte dos núcleos em uso:

```bash
node scripts/equity169.ts
node scripts/flops.ts
for d in 10 15 20 30 40 60 100; do node scripts/solve-preflop.ts $d; done
```

`equity169.ts` calcula a equity de cada mão contra cada outra e `flops.ts` escolhe os flops que representam todos. `solve-preflop.ts` resolve o pré-flop, joga os 24 potes de dois jogadores mais comuns em 12 flops, corrige o valor de cada mão com o resultado e repete quatro vezes. Leva de 15 a 30 minutos por stack.

Os valores medidos ficam em `scripts/edges/`. Rodar de novo continua a partir deles; apague o arquivo para começar do zero, ou use `node scripts/solve-preflop.ts 30 0` para refazer só o cálculo final.

`node scripts/bench.ts` mede o custo de uma iteração do solver pós-flop.
