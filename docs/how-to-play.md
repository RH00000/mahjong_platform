# How to play Xiamen mahjong (厦门麻将)

A short guide for players. The exact rules the game follows are in [rules.md](rules.md); each section below links to its part.

## The goal

Be the first to complete a hand of **5 sets + 1 pair** (17 tiles).
- A set is a run (3 in a row in one suit, like 3-4-5 筒) or 3 of a kind.
- A Kong (4 of a kind) counts as one set.
- Sets you made by calling a discard count too.
- No seven pairs, no thirteen orphans.

A hand ends with a winner, or with a draw. A match is several hands, scored (see Scoring below).

## The tiles

144 tiles:
- 3 suits, 万 (characters), 条 (bamboo) and 筒 (dots), ranks 1–9, 4 copies each.
- Winds 东 南 西 北 and dragons 中 发 白, 4 copies each. 白 is a normal tile here.
- 8 flowers (春夏秋冬 梅兰竹菊). A flower is never part of a hand: when you get one, it's laid out beside you and you draw a replacement. The game does this for you.

The banker starts with 17 tiles, everyone else with 16. [Exact rules →](rules.md#deal)

## The Gold (金)

After the deal, one tile is flipped face up: the **indicator**, shown in the middle of the table. The other 3 copies of that tile are **golds**.
- A gold is a wild tile: it can stand in for any tile, but only in the concealed part of your hand when you win.
- A gold can't be used to call a Chow, Pong or Kong.
- You can discard a gold, but then nobody can call it, and you can only win on your own draw until your next turn.

[Exact rules →](rules.md#opening-the-gold-开金) · [What gold can do →](rules.md#what-gold-can-do)

## Your turn

Play goes counterclockwise, starting with the banker.
1. Draw a tile.
2. If you can, you may declare a concealed Kong (all 4 in your hand) or add a 4th tile to a Pong you already laid out. You then draw a replacement.
3. Win, if the draw completed your hand, or discard one tile.

**Controls:** click a tile to select it, click it again (or press Enter) to discard. ← → move the selection.

[Exact rules →](rules.md#a-turn) · [Kongs →](rules.md#gangs-杠)

## Calling a discard

When someone discards, other players may get buttons for a few seconds:

| Button | Key | When |
|---|---|---|
| **Win** 胡 | W | The discard completes your hand. Anyone can. |
| **Kong** 杠 | K | You hold 3 of that tile. Anyone can. Lay out 4, draw a replacement, then discard. |
| **Pong** 碰 | P | You hold 2 of that tile. Anyone can. Lay out 3, then discard. |
| **Chow** 吃 | C | It makes a run with 2 of your tiles. Only the next player can. If there's more than one run, pick one with 1–2. |
| **Pass** | Esc | Let it go. |

- If several players call, **Win beats Pong/Kong, which beats Chow.**
- If two players can win on the same tile, the one next in turn after the discarder gets it.
- **Passing a win has a cost:** if you could have won on a discard and didn't (calling Pong, Kong or Chow on it counts as passing), you can't win on any discard until your next turn. You can still win on your own draw.
- When your clock runs out, the bot plays that decision for you, and it always takes a win.

[Exact rules →](rules.md#calls-on-a-discard)

## Ways to win

- **Win on a discard** (平胡): someone else's discard completes your hand.
- **Self-drawn** (自摸): your own draw completes it. A replacement draw counts.
- **Robbing the Kong** (抢杠): someone adds a 4th tile to their Pong, and that tile completes your hand.
- **Youjin** (游金): you have 5 sets and a gold as half of your pair, so any tile you draw finishes the pair. To start it, discard the other half of the pair. From then on you can only win on your own draw.

Special wins at the very start of the hand:
- **Tianhu** (天胡): the banker's opening 17 tiles are already a winning hand.
- **Sanjindao** (三金倒): you hold all 3 golds. You win, whatever the rest of your hand is. Only right after the deal, or on your last turn before the hand ends in a draw.
- **Qiangjin** (抢金): right after the gold opens, a player whose hand plus the face-up indicator makes a winning hand can take the indicator and win. Each player gets one chance. The banker gets theirs with their first discard.

[Exact rules →](rules.md#winning-胡)

## A draw

If nobody has won when only 16 tiles are left in the wall, the hand ends in a draw. The number under the wall counts down to it. [Exact rules →](rules.md#draw-game-臭庄--流局)

## Scoring

A match is one 考: everyone starts with **100 水**, and hands are played until someone has 0. The banker stays when they win or the hand is a draw; otherwise the next player banks.

When someone wins, **each of the other three pays them (base + 水) × multiplier**. The discarder pays the same as the others.
- **Base:** 8. For the banker, 16, doubling for every hand they stay banker (16, 32, 64…).
- **水** is counted in the winner's hand: each flower 1 (a full set of 4 counts 8 instead), each gold 1, and these sets:

| Set | Suits | Winds, dragons |
|---|---|---|
| Pong (called) | 0 | 1 |
| Concealed pung | 1 | 2 |
| Kong (called or added) | 2 | 3 |
| Concealed Kong | 3 | 4 |

- **Multiplier**, one per win:

| Win | × |
|---|---|
| Win on a discard | 1 |
| Self-drawn, Robbing the Kong | 2 |
| Youjin, Qiangjin, Tianhu, Sanjindao right after the deal | 4 |
| Sanjindao on the last turn | 3 |

A player who owes more than they have pays what's left. A draw pays nothing.

After each hand the panel shows the sum and everyone's change. Press **Next hand**: it deals once everyone is ready, or after 20 seconds. After the last hand, the standings show who won, and **Rematch** starts a new match with the same table.

[Exact rules →](rules.md#scoring)

## Not in the game yet

双游 / 三游. [rules.md →](rules.md#not-in-v1--v2)
