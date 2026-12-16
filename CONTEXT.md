# Brain Tester

A multiplayer letter word game on the brain-tester scaffold: anonymous Players join a Session, take turns picking Letters, fill four cells (Name, Animal, Place, Thing) with Answers, peer Markers grade whole rows, the server scores valid ones, and Disputes — arbitrated by Validation — settle disagreements.

## Language

**Session**:
A live game room created by a Host, which Players join with a session code. No accounts — Players are anonymous.
_Avoid_: lobby, room, match

**Player**:
A participant in a Session, identified only by a display name chosen at join time.
_Avoid_: user, account

**Host**:
The Player who created the Session; sets each Round's Countdown and ends the game.

**Round**:
One turn of the game — a Letter is picked, Players submit Answers, a Countdown runs, peer Markers grade the Answers, Disputes settle via Validation, and the Round is scored and locked.
_Avoid_: turn, stage

**Letter**:
The single A–Z character every Answer in a Round must start with. Players pick Letters in turn; no Letter repeats until all 26 have been used.
_Avoid_: category, theme

**Picker**:
The Player whose turn it is to choose the Round's Letter. The Picker also plays — submits an Answer and earns Points.
_Avoid_: referee

**Marker**:
The peer who grades another Player's row in a Round — all four of that Player's Answers at once. Each Round assigns a random derangement of Players: every row gets a different peer Marker and nobody grades their own. Grading has no timer; the Host can force-end it, and ungraded cells then fall back to Validation. The Marker has final say on validity; the Validation corpus serves as a suggestion shown beside each cell.
_Avoid_: judge, referee

**Answer**:
A Player's submission for one of a Round's four cells — Name, Animal, Place, Thing — starting with the Round's Letter; at most one Answer per cell per Round, and a Player may leave any cell empty. A Name needs only the Letter; the other three cells are corpus-checked by Validation, but never at submission time — a peer Marker grades validity, and Validation only arbitrates Disputes.
_Avoid_: guess, word, entry

**Validation**:
The corpus check (WordNet/GeoNames wordlists, `app/validation.py`) that an Answer is genuinely an animal, place, or object for its Letter. Never run on submissions — only at Dispute time, where it arbitrates with final authority. Doubles as a suggestion shown to Markers.
_Avoid_: moderation, filtering

**Points**:
What one Answer earns in a Round: 10 if unique among the Round's valid Answers in its category, 5 if shared with at least one other valid Answer in the same category, 0 if invalid or the cell was left empty. Dispute transfers are separate from Points earned.
_Avoid_: score

**Total**:
A Player's running Points across all Rounds of a Session, including dispute transfers; decides the Winner when the Host ends the game.
_Avoid_: leaderboard

**Dispute**:
A Player's flag that another's Answer fails Validation — raised only while the Round is grading, and blind: the flag reveals only whose cell and which category. Raising the Dispute reveals the word publicly. At scoring, flagged Answers are arbitrated by Validation (overriding the Marker's grade), and every resolved dispute moves 3 Points from the losing side to the winning side — upheld: submitter −3, disputer +3; rejected: disputer −3, submitter +3. Limits: one Dispute per Answer per Round and one per Player per Round.
_Avoid_: vote, challenge

**Countdown**:
The timer for a Round's submission phase. It starts when the first Answer is submitted; the Host sets its length per Round (default 30 seconds, clamped to 5–300). Grading runs untimed.
_Avoid_: clock, timer

**Winner**:
The Player with the highest Total when the Host ends the game.
