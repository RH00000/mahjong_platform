# Rules: Xiamen mahjong (厦门麻将), v1

This is the spec the engine follows. When a rule here disagrees with a blog, this file wins: it's how my family's table plays, with gaps filled from Xiamen/Minnan sources (listed at the bottom).

v1 played one hand with no scoring. v2 plays a match of several hands, scored as in "Scoring" below.

## Tiles

144 total:
- 3 suits (万 / 条 / 筒), ranks 1-9, 4 copies each = 108
- Winds 东南西北, 4 each = 16
- Dragons 中 发 白, 4 each = 12
- Flowers/seasons 春夏秋冬 梅兰竹菊, 1 each = 8

白板 is a normal dragon tile, same as 中 and 发. It does NOT stand in for the gold.
(Most written Xiamen rules say 白板 takes the gold indicator's face value. Our table doesn't play that way. Keep it as a config flag `baibanSubstitutesGold`, default false.)
With the flag on, if the gold is 白板 itself, there's no stand-in: the other 3 白 are just golds.
With the flag on and the gold not 白板, 白 is a plain tile of the gold's type in every way: it can be used in chi, peng and gang, can be called when discarded, and counts as that type when winning.

## Wall

The wall is stacks of 2 tiles (top + bottom), 72 stacks total.
- Normal draws come from the head.
- Flower replacements and kong replacements come from the tail.
- Tail order: the top of the last stack, then the bottom of that same stack, then the top of the next stack toward the head, and so on.

## Deal

- First hand: the banker is picked at random (stands in for the dice roll). After that, banker rotation decides it.
- At the table the dice pick where the wall is broken, and the banker grabs first (4 at a time ×4, then the banker takes one extra, for 17/16). In the engine the head is just the start of the shuffled wall and the banker takes the first 17 tiles, then each other seat in turn order takes the next 16. The break point and grab order don't change the odds, so they're cosmetic, same as the top-tiles-only counting.

1. Banker gets 17 tiles, everyone else gets 16.
2. Flowers: starting with the banker and going in turn order, each player lays out every flower in hand face up and draws replacements from the tail. A flower drawn as a replacement is laid out too and replaced again, until the player draws no flower. Then the next player goes. Every flower laid out is kept by that player (for scoring later).
3. Any flower drawn later in the game: lay it out right away and draw a replacement from the tail.

## Opening the gold (开金)

Done once, after all flower replacement is finished.

1. Banker rolls 2 dice (sum 2-12).
2. Count that many tiles from the tail, counting **only the topmost visible tile of each stack**. If flower replacement already took a stack's top tile, its bottom tile counts as that stack's tile. The tile you land on (the Nth visible tile from the tail, N = the dice sum) is flipped face up: that's the indicator. At most one stack is half-eaten and N is at least 2, so the indicator is always the top of a full stack.
3. If the indicator is a flower, the banker keeps it as one of their flowers, with no replacement draw. Then flip the next exposed tile: the bottom of that same stack, then the top of the next stack toward the head, and so on, until it's not a flower. Every flower taken this way goes to the banker.
4. The indicator stays face up on the table (it can be taken by 抢金, see below). The other 3 copies of that tile type are gold (金). Any non-flower tile can be gold, 白板 included.
5. The indicator is never drawable. At the table it stays face up in the wall and gets moved to the next undrawn stack whenever draws reach it. In the engine it is removed from the wall at the flip and stored as `state.goldIndicator`, so the draw order is the same. It does NOT count toward the 16-tiles-left draw check.

Note: the "top tiles only" counting and moving the indicator to the next undrawn stack are our table's practice; I couldn't find either written anywhere. For a digital game both are cosmetic: the first only changes which random tile becomes the indicator, and the second doesn't change the draw order.

## What gold can do

- Gold can stand in for any non-flower tile, but only inside your concealed hand when you win.
  - A gold can even count as a 5th copy of a type (e.g. 1111m + gold as 1m). Nobody checks this at the table.
- Gold can't be used in a chi, peng, or gang.
- Holding gold does NOT stop you from winning on a discard (our table's rule; some groups ban it).
- You may discard a gold. Then:
  - nobody can chi, peng, gang, or hu on that gold;
  - the player who discarded it can only win by self-draw until their next turn. No 抢杠 either: same reasoning as 游金, it's another player's tile.

## A turn

Draw from the head -> (flower? lay it out, replace from the tail, repeat) -> optional concealed gang or add-on gang (replacement from the tail) -> either declare a self-draw win or discard one tile.

Play goes counterclockwise: banker first, then the player to the banker's right, and so on.

## Calls on a discard

Who can call what:
- 胡: any player, if the discard completes their hand.
- 碰: any player holding 2 of that tile. Lay the 3 face up, then discard.
- 明杠: any player holding 3 of that tile. Lay the 4 face up, draw a replacement from the tail, then discard.
- 吃: only the next player in turn order (the discarder's right-hand neighbour). Lay the run face up, then discard.

Priority when more than one player wants it: **胡 > 碰/杠 > 吃**.

If two or more players can 胡 on the same tile, the one closest in turn order after the discarder wins (截胡). Only one winner.

After a peng/gang/chi, the caller discards, and play continues from the caller.

If you could 胡 on a discard and pass, you can't 胡 on any discard until your next turn comes around. Self-draw is still fine.
Any response except 胡 counts as a pass here: calling 碰/杠/吃 on a tile you could have won on is still a skip.
Passing a 抢杠 you could have taken is a skip too: it's another player's tile.
"Your next turn" is any turn you get, whether by drawing or by calling 碰/杠/吃. One exception: the turn you get by calling a tile you could have won on doesn't clear the skip that same call caused. Only your next turn after that does.

## Gangs (杠)

- 暗杠: you hold all 4 (drawn or dealt). Set them aside face down on your turn, draw a replacement from the tail, then discard. Other players can't see which tile it is.
- 加杠: you have an exposed peng and hold the 4th copy, whether you just drew it or have held it for a while. Add it to the peng on any of your turns, then draw a replacement from the tail. (Holding it back is a way to dodge 抢杠.)
- 明杠: see "Calls on a discard" above.

## Winning (胡)

A winning hand is **5 sets + 1 pair** = 17 tiles.
- A set is a run (3 in a row, same suit) or a triplet. A gang counts as one set.
- Called sets (chi/peng/gang) count toward the 5.
- Gold can fill any spot in the concealed part.
- No seven pairs, no thirteen orphans.

Ways to win:
- 平胡: on another player's discard.
- 自摸: on your own draw (a gang/flower replacement counts as a self-draw).
- 抢杠: when someone does a 加杠 with a tile that completes your hand, you can take it. Counts as a self-draw.

Special wins, highest priority first when they clash at the start of the hand:
1. **天胡**: banker's 17 tiles are already a complete hand once the flowers are replaced and the gold is opened.
   - 天胡 and the opening 三金倒 are declared right after the gold is opened. A pass there is final: the banker can't declare 天胡 later, and 三金倒 waits for the last turn before a draw.
2. **三金倒**: hold all 3 golds. Wins no matter what the rest of the hand is. Only allowed right after the deal (once the gold is opened) or on your last turn before the hand ends in a draw. Calls change who draws next, so "last turn" means: a turn where you drew and 19 or fewer tiles are left after your draw (at most 3 more head draws before 16).
3. **抢金**: right after the gold is opened.
   - A non-banker wins if their 16 tiles + the face-up indicator make a complete hand.
   - The banker wins if they can discard 1 tile and their remaining 16 + the indicator make a complete hand.
   - Non-bankers beat the banker. Among non-bankers, the one closest in turn order after the banker wins.
   - The indicator counts as a gold in the winner's hand.
   - Timing: right after the gold is opened, each non-banker can declare 抢金 once. If nobody does, the banker can declare it with their first discard. After that, 抢金 is gone for the hand.
   - A non-banker who passes 抢金 can't take it back later, including in the claim window for the banker's first discard (they can still claim that discard normally).

**游金**: you have 5 complete sets plus 1 gold left, and the gold is your pair's missing half. So any tile you draw makes the pair.
- To start it, discard the other half of the pair. You're now in 游金.
- You can only win by self-draw. Since any draw completes the pair, your next draw wins, unless someone else wins first.
- If a 吃/碰 or a gang breaks that shape (5 complete sets + the gold), 游金 ends, and a later self-draw win is an ordinary 自摸 (×2).
- While in 游金 you can only win on your own draw: no discard win, no 抢杠. (抢杠 is scored like a self-draw, but it's still another player's tile.)
- The engine should flag 游金 wins separately from normal self-draws, for scoring later.

## Draw game (臭庄 / 流局)

If nobody has won and only 16 tiles are left in the wall, the hand ends in a draw.
The check happens only before a draw from the head. Flower and gang replacements can take the wall below 16; the hand then ends at the next head draw.

## Banker rotation

- Banker wins, or the hand is a draw: banker stays.
- Anyone else wins: the next player in turn order becomes banker.
- Track a `bankerStreak` counter: how many hands in a row the current banker has held it, starting at 1 on their first hand. It sets the banker's base (see Scoring).

## Scoring

Based on the 联众 Xiamen table, with its gaps filled by our table's answers.

### A match (一考)

- Everyone starts with **100 水**. At a real table this is one 考 of poker cards: the 1, 2, 3, 4 (face value), the 5 (counts as 50) and four 10s.
- Hands are played one after another, with banker rotation as above. The first hand's banker is random.
- The match ends after the hand in which any player reaches 0. Final standings rank players by what they have left.
- The four stacks always add up to 400.

### What a win pays

Only the winner collects. **Each of the other three players** pays the winner:

> **(底 + 水) × multiplier**

This holds for every win, a discard win included: the discarder pays the same as the other two.

- **底 (base)** follows the winner:
  - a non-banker wins: 底 = 8;
  - the banker wins: 底 = 16 × 2^(bankerStreak − 1), so 16, 32, 64, 128… No cap. It's back to 16 for the next banker.
- **水** is counted from the winner's hand only (see below).
- **Multiplier**: one per win, set by how it was won. They never stack.

| Win | Multiplier |
|---|---|
| 平胡 (on a discard) | ×1 |
| 自摸 (own draw, gang/flower replacement included) | ×2 |
| 抢杠 | ×2 |
| 游金 | ×4 |
| 抢金 | ×4 |
| 天胡 | ×4 |
| 三金倒 right after the deal | ×4 |
| 三金倒 on the last turn before a draw | ×3 |

- **Can't pay in full:** a player who owes more than they have pays what they have and ends at 0. The winner gets less. Nobody goes below 0.
- **Draw game:** nobody pays anything. The banker stays, so `bankerStreak` goes up by 1 and their base doubles.
- **Discarding a gold** has no penalty beyond the play rule above (self-draw only until your next turn). The discarded gold just doesn't count as 水.
- No flat 游金 bonus (游金奖): 游金 is worth its ×4 and nothing more.

### 水 (counted in the winner's hand)

| Item | 水 |
|---|---|
| each flower | 1 |
| a full 春夏秋冬 or 梅兰竹菊 (replaces those 4 singles) | 8 |
| all eight flowers (both sets) | 16 |
| each gold in hand when you win (used anywhere, or not) | 1 |

Sets. "Suit" is 万/条/筒; "honor" is a wind or dragon:

| Set | Suit | Honor |
|---|---|---|
| 碰 (exposed pung, from a discard) | 0 | 1 |
| 暗刻 (concealed pung, all 3 drawn yourself) | 1 | 2 |
| 明杠 or 加杠 | 2 | 3 |
| 暗杠 | 3 | 4 |

- Flower sets: a set counts 8 instead of its 4 singles. With both sets complete, that's 8 + 8 = 16, not a separate bonus on top.
- A pung finished by the winning discard is a 碰, not a 暗刻. A pung finished by your own winning draw is a 暗刻.
- Only a 暗刻 of three real tiles counts. A pung that uses a gold scores nothing as a pung, though the gold still scores its own 1.
- If a hand splits into sets more than one way, it scores the split worth the most 水.
- 抢金: the indicator counts as a gold in the winner's hand, so it adds 1.
- 三金倒: the rest of the hand doesn't have to be complete, so only flowers, golds and the sets already laid out (碰, 明杠, 加杠, 暗杠) count. Concealed tiles score nothing.

### Worked examples

Notation: m = 万, p = 筒, s = 条, G = a gold. Players A (banker), B, C, D in turn order, 100 水 each at the start unless stated.

**1. 平胡.** B wins on C's discard 9s. Hand: 123m 456m 789m 234p 567s 99s. Flowers: 春.
水 = 1 (春). Each pays (8 + 1) × 1 = **9**. B +27; A, C, D −9 each.

**2. 自摸 with sets, a flower and a gold.** B self-draws. Hand: 碰 中中中, 暗杠 东东东东, 555m, 12p+G, 789s, 99p. Flowers: 梅, 兰. (With an 11p pair instead, the best split would be 111p + 2p/G, worth 1 more.)
水 = 1 (中 碰, honor) + 4 (东 暗杠, honor) + 1 (555m 暗刻, suit) + 2 (flowers) + 1 (gold) = 9. Each pays (8 + 9) × 2 = **34**. B +102.

**3. A pung finished by a discard is a 碰.** B holds 55m and wins on D's discard 5m. Rest: 123p 456p 789p 234s 99s. No flowers, no gold in hand.
555m is a 碰 of a suit tile: 0. 水 = 0. Each pays (8 + 0) × 1 = **8**.
Had B drawn the 5m instead, 555m would be a 暗刻 (1): each would pay (8 + 1) × 2 = 18.

**4. A gold in a pung.** B self-draws. Hand: 55m+G (G as 5m), 123p 456p 789p, 234s, 99s. B discarded another gold earlier in the hand.
The 5m pung uses a gold, so it scores 0. The gold in hand scores 1, the discarded one 0. 水 = 1. Each pays (8 + 1) × 2 = **18**.

**5. Flower sets.** B wins on a discard with 春夏秋冬 + 梅 and nothing else that scores.
水 = 8 (full 春夏秋冬) + 1 (梅) = 9. Each pays (8 + 9) × 1 = **17**.
With all eight flowers, 水 would be 16: each would pay 24.

**6. Best split.** B self-draws. Hand: 111m 222m 333m 456p 789s 东东.
111222333m could be three runs (0) or three 暗刻 (1 each). It scores the better split: 水 = 3. Each pays (8 + 3) × 2 = **22**.

**7. Banker on a streak.** A is banker with `bankerStreak` = 2, so 底 = 32. A wins on B's discard with two flowers.
水 = 2. Each pays (32 + 2) × 1 = **34**. A +102. A stays banker with streak 3, base 64.

**8. 游金.** B is in 游金 (5 sets + one gold waiting for its pair) and draws. One flower.
水 = 1 (flower) + 1 (the gold) = 2. Each pays (8 + 2) × 4 = **40**. B +120.

**9. 抢金.** Right after the gold is opened, C's 16 tiles + the indicator make a complete hand. C also holds one gold. No flowers.
水 = 1 (indicator, as a gold) + 1 (held gold) = 2. Each pays (8 + 2) × 4 = **40**. C +120.

**10. 天胡.** Banker A, first hand (streak 1, 底 = 16), has a complete hand after the gold is opened, with one gold and one flower.
水 = 2. Each pays (16 + 2) × 4 = **72**. A +216.

**11. 三金倒.** B holds all three golds right after the deal and one flower.
水 = 3 (golds) + 1 = 4. Each pays (8 + 4) × 4 = **48**.
The same three golds on B's last turn before a draw, with a 碰 发发发 laid out: 水 = 3 + 1 + 1 (发 碰) = 5. Each pays (8 + 5) × 3 = **39**.

**12. 抢杠.** D adds a 4th 6s to a 碰 (加杠). B robs it to complete 456s. One flower.
水 = 1. Each pays (8 + 1) × 2 = **18**.

**13. Draw.** The wall is down to 16 and nobody won. Nobody pays. Banker A stays: streak 1 → 2, base 16 → 32.

**14. Can't pay, match ends.** Stacks: A 100, B 70, C 25, D 205. Banker A (streak 1) self-draws with 水 4. Each owes (16 + 4) × 2 = 40.
B pays 40, D pays 40, C has only 25 and pays 25. A gets +105.
Final: A 205, D 165, B 30, C 0. C hit 0, so the match ends: A, D, B, C. (Total 400.)

## Not in v1 / v2

- 双游 / 三游 (discarding the gold again while in 游金 for a bigger payout). 联众 scores them ×8 / ×12. Left out of v2.
- 天听 (ready at the deal, ×4 in 联众). Left out: the source doesn't say how it plays.
- 跟打 (having to follow-discard a lone honor tile someone already discarded). A play rule from 联众, not scoring. Left out.
- False wins (诈胡): the online game only shows a 胡 button when the win is valid, so this can't happen.

## Sources

- kzpn200, "Xiamen (Amoy) Mahjong": https://kzpn200.blogspot.com/2015/12/xiamen-amoy-mahjong.html
- 厦门麻将, 百度百科: https://baike.baidu.com/item/%E5%8E%A6%E9%97%A8%E9%BA%BB%E5%B0%86/5229316
- 厦门麻将【科普】, 豆瓣: https://www.douban.com/group/topic/22687534/
- 18183, 厦门麻将游金实战教学: https://www.18183.com/xxpd/yxzx/8782964.html
- fj173, 福州麻将 (flower-as-indicator rule, 抢金 order): http://www.fj173.net/gamedetail.do?gameId=900
- 莆田麻将, 百度百科 (抢金 among several non-bankers): https://baike.baidu.com/item/%E8%8E%86%E7%94%B0%E9%BA%BB%E5%B0%86/56035190
- 联众, 厦门麻将规则 (the scoring table: 底, 水, multipliers, draws): https://www.ourgame.com/game/game-intro-new/df/fj/h2g/xmmj_003.html
- 18183, 厦门麻将入门全解析 (连庄 doubling, 抢金 ×4): https://www.18183.com/xxpd/yxzx/8782957.html
- 百度知道, 厦门麻将50一考什么意思 (100 水 in poker cards): https://zhidao.baidu.com/question/290897441.html
