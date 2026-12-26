# Rules the simulator checks

Written from `docs/rules.md`, the engine code and the existing tests. `docs/rules.md` stays the spec; this is the same game cut into numbered rules so that a check, a bug or a test can point at one. Where the spec is silent or contradicts itself, the rule says what the engine does today and links a question (Q1, Q2, ...) at the bottom.

"Closest" always means closest in turn order. Seat s+1 plays after seat s. A **set** is a run, a triplet or a gang. `m` is the number of sets a player has laid out.

## Tiles (T)

- **T1.** 144 tiles, ids 0-143, each exactly once. Types 0-8 are 万 1-9, 9-17 筒 1-9, 18-26 条 1-9, 27-30 东南西北, 31 白, 32 发, 33 中, 4 copies each (id = type × 4 + copy). Ids 136-143 are the flowers 春夏秋冬 梅兰竹菊, one each.
- **T2.** At every moment each tile is in exactly one place: the wall, the indicator, or one player's hand, laid-out sets, flowers or discards. A discard that is called moves to the caller's set. A discard or gang tile that is won on moves to the winner's hand.
- **T3.** A flower is never in a hand or a set.
- **T4.** 白 is an ordinary dragon. With the flag `baibanSubstitutesGold` on (off at our table) and the gold not 白 itself, 白 is in every way a plain tile of the gold's type, for chi, peng, gang, being called and winning. It is not a gold.

## Wall and deal (D)

- **D1.** 72 stacks of 2, top and bottom. Head draws take the first stack's top, then its bottom, then the next stack. Tail draws take the last stack's top, then its bottom, then the stack before it.
- **D2.** The banker gets the first 17 tiles, then each next seat 16.
- **D3.** From the banker on, each player lays out their flowers and replaces each from the tail until they hold none. A flower drawn as a replacement is laid out and replaced too. Then the next player.
- **D4.** Two dice, sum N. The indicator is the visible (topmost remaining) tile of the Nth stack from the tail. If it is a flower, the banker keeps it with no replacement, and the next exposed tile is flipped (that stack's bottom, then the next stack toward the head) until it isn't a flower.
- **D5.** The indicator leaves the wall and is never drawn. The other 3 tiles of its type are **golds**.

## Hand sizes (H)

- **H1.** A player who must act on their turn holds 17 − 3m concealed tiles. Everyone else holds 16 − 3m. A gang counts as one set, so its 4th tile is paid for by a replacement draw.
- **H2.** While a 加杠 can still be robbed, the 4th tile stays in the ganging player's hand (they hold 17 − 3m).

## Golds (G)

- **G1.** A gold stands in for any non-flower tile, only in the concealed part of a hand, only when winning. It can stand for a 5th copy of a type.
- **G2.** A gold can't be part of a chi, peng or gang.
- **G3.** A gold may be discarded. Nobody can call it or win on it, and the next player draws.
- **G4.** After discarding a gold, that player can't win on another player's tile (discard or 抢杠) until their next turn starts.
- **G5.** Holding golds doesn't stop a win on a discard.

## A winning hand (W)

- **W1.** 5 sets + 1 pair, 17 tiles. Laid-out sets count toward the 5. The concealed 17 − 3m tiles must split into 5 − m sets (runs of 3 in one suit, or triplets) and a pair, golds filling any spot.
- **W2.** No seven pairs, no thirteen orphans. Honors make no runs.

## Turns (P)

- **P1.** The banker acts first with 17 tiles and no draw. After a discard nobody takes, the next seat draws from the head.
- **P2.** A drawn flower is laid out and replaced from the tail, repeatedly.
- **P3.** On a turn a player may discard any tile they hold, declare a gang (K1, K2), or declare 自摸 if the turn has drawn a tile and the hand is complete. A turn that started with 吃 or 碰 has not drawn, so it has no win until a gang replacement is drawn. (Q1)
- **P4.** Draw game: before a head draw, if 16 or fewer tiles are left in the wall, the hand ends with no winner. Replacements can go below 16. The last discard can still be called or won on.
- **P5.** If a replacement is needed and the wall is empty, the hand ends as a draw game. (Q2)
- **P6.** Every hand ends, by a win or a draw game.

## Calls on a discard (C)

- **C1.** 胡: any other player whose hand the tile completes, unless S1, G4 or Y3 forbids it.
- **C2.** 碰: any other player holding 2 or more non-gold tiles of that type.
- **C3.** 明杠: any other player holding 3 non-gold tiles of that type, if the wall isn't empty. Replacement from the tail.
- **C4.** 吃: only the seat after the discarder, with 2 non-gold hand tiles that make a run with it.
- **C5.** 胡 > 碰/杠 > 吃. Two 胡: the closest after the discarder wins, one winner only.
- **C6.** Every eligible seat answers once, in any order. The window closes when everyone has answered, or as soon as no missing answer could beat the best one given.
- **C7.** After 吃 or 碰 the caller discards without drawing. After 明杠 they draw a replacement, then play as in P3. Play continues from the caller.
- **C8.** A window opens only if someone can answer with something other than a pass.

## Skipped wins (S)

- **S1.** A player who could win on another player's tile (discard or 抢杠) and answers anything else can't win on another player's tile until their next turn starts. 自摸 is not affected.
- **S2.** Any turn counts, by drawing or by calling. Exception: the turn gained by calling the very tile they could have won on doesn't clear the skip. The turn after it does.
- **S3.** A gang and its replacement draw happen inside a turn. They don't start a new one, so they don't clear a skip that S2 kept.

## Gangs (K)

- **K1.** 暗杠: 4 non-gold tiles of one type in hand, on your own turn, if the wall isn't empty (Q3). Replacement from the tail. It can't be robbed, and others don't see which tile it is.
- **K2.** 加杠: an own 碰 plus the 4th tile in hand, on any own turn, if the wall isn't empty. Replacement from the tail.
- **K3.** 抢杠: before a 加杠 goes through, any other player whose hand the tile completes may win on it, unless S1, G4 or Y3 forbids it. Only 胡 or pass. The closest wins. The robbed set stays a 碰.

## Opening wins (O)

- **O1.** Right after the gold is opened, in one window: 天胡 (the banker's 17 are complete) > 三金倒 (holds all 3 golds) > 抢金 (a non-banker's 16 + the indicator as a gold are complete). Between two 抢金, the closest after the banker. A player who qualifies for more than one is offered the highest. (Q4)
- **O2.** A pass is final: no 天胡 later, and no non-banker 抢金 later.
- **O3.** If nobody wins in that window, the banker may declare 抢金 with their first discard: drop one tile so that the other 16 + the indicator as a gold are complete. It is gone once they discard or gang. (Q5)
- **O4.** 三金倒 is also allowed on a last turn: a turn that has drawn, with 19 or fewer tiles left in the wall. If the hand is also complete it counts as 自摸 (or 游金), not 三金倒. (Q6)

## 游金 (Y)

- **Y1.** The shape: 5 complete sets (golds may help) plus one leftover gold, so any tile makes the pair.
- **Y2.** A player enters 游金 by a discard that leaves that shape. (Q7)
- **Y3.** In 游金 they can't win on another player's tile. They may still call it.
- **Y4.** A win on their own draw while in 游金 is a 游金 win, not a 自摸.
- **Y5.** 游金 is the shape. When a discard, a call or a gang breaks the shape, they are no longer in 游金. A gang that keeps it keeps 游金. (Q8)

## Scoring (X)

- **X1.** Only the winner collects. Each of the other three owes (底 + 水) × multiplier. A draw game pays nothing.
- **X2.** 底: 8 for a non-banker; 16 × 2^(streak − 1) for the banker.
- **X3.** Multiplier: 平胡 1; 自摸, 抢杠 2; 游金, 抢金, 天胡, opening 三金倒 4; last-turn 三金倒 3.
- **X4.** 水: 1 per flower, but a full 春夏秋冬 or 梅兰竹菊 counts 8 instead of 4. 1 per gold in the winner's hand, plus 1 for the indicator in a 抢金.
- **X5.** 水 per set, suit / honor: 碰 0/1, 暗刻 1/2, 明杠 and 加杠 2/3, 暗杠 3/4. Runs 0.
- **X6.** A 暗刻 is a triplet of 3 real (non-gold) tiles in the concealed hand. A triplet with a gold scores 0. A triplet that needs the tile won from another player (discard or 抢杠) is a 碰.
- **X7.** If the hand splits more than one way, the split worth the most 水 counts.
- **X8.** 三金倒 scores flowers, golds and laid-out sets only.
- **X9.** A player who owes more than they have pays what they have. Stacks always total 400 and never go below 0. The match is over after a hand that leaves anyone at 0.
- **X10.** The banker stays on a banker win or a draw game and the streak grows by 1. Otherwise the next seat banks with streak 1.

## Determinism (R)

- **R1.** The same seed deals the same hand, and the same seed plus the same moves gives the same states.
- **R2.** An illegal move is refused and changes nothing.

## Questions for Richard

None of these block the simulator. Each one says what the engine does now, and the checks follow that.

- **Q1. Gang straight after 吃 or 碰.** "Calls on a discard" says 吃/碰 "then discard", but the gang section says "on your turn" and "on any of your turns". The engine allows a 暗杠 or 加杠 right after a 吃/碰, and a win on its replacement counts as 自摸. Right?
- **Q2. A replacement when the wall is empty.** The rules don't cover it. If the last tile of the wall is a flower drawn as a replacement, there is nothing left to draw. I treat it as a draw game. OK?
- **Q3. Gangs with an empty wall.** The engine doesn't offer a gang when nothing is left to draw. The rules don't say so. OK?
- **Q4. Qualifying for two opening wins.** A non-banker holding 3 golds whose hand + the indicator is also complete is offered only 三金倒. Both pay ×4, but 抢金 would count concealed triplets and the indicator, so it pays more. Should they get to pick?
- **Q5. Banker gangs first.** The rules give the banker 抢金 "with their first discard". The engine takes it away if they declare a 暗杠 before that discard. Should it survive the gang?
- **Q6. Three golds and a complete hand on a last turn.** The engine calls it 自摸 (×2) even though 三金倒 would be ×3. The priority list only covers the start of the hand. Which one should it be?
- **Q7. The 游金 shape without a discard.** You can get to 5 sets + a gold by a 暗杠, or be dealt it and pass the 抢金. The next draw wins, but as 自摸 ×2, because the rule says 游金 starts with a discard. Right?
- **Q8. Losing 游金.** The rules never say 游金 can end. I read it as the shape: a 吃/碰, or a gang that uses a tile from a run, breaks it, and a later win is a 自摸 ×2. Agreed?
- **Q9. A second skip.** You skip a win, then before your next turn 碰 another tile that would also have completed your hand. You weren't allowed to win on it, so the engine says this call didn't cause a skip and the new turn clears the old one. Right?
- **Q10. Discarding what you just called.** After 碰 5万 you may discard the 4th 5万, and after 吃 with 3-4 on a 5 you may discard a 2 or 5. The rules don't forbid it. Does your table?
