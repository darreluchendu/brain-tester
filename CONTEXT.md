# Brain Tester

A multiplayer letter word game on the brain-tester scaffold: anonymous Players join a Session, take turns picking Letters, submit animal/place/object Answers, peer Markers grade them, the server scores valid ones, and Disputes — arbitrated by Validation — settle disagreements.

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
The peer who grades another Player's Answer in a Round. Each Round assigns a random derangement — every Player's Answer gets a different peer Marker, nobody grades their own. The Marker has final say on validity; the Validation corpus serves as a suggestion. A Marker's own Answer has no grade and counts as valid unless Disputed.
_Avoid_: judge, referee

**Answer**:
A Player's submission in a Round: an animal, place, or object starting with the Round's Letter. Submissions are not corpus-checked — a peer Marker grades validity, and Validation only arbitrates Disputes.
_Avoid_: guess, word, entry

**Validation**:
The corpus check (WordNet/GeoNames wordlists, `app/validation.py`) that an Answer is genuinely an animal, place, or object for its Letter. Never run on submissions — only at Dispute time, where it arbitrates with final authority. Doubles as a suggestion shown to Markers.
_Avoid_: moderation, filtering

**Points**:
What one Answer earns in a Round: 10 if unique among the Round's valid Answers, 5 if shared with at least one other valid Answer, 0 if invalid or not submitted. Dispute transfers are separate from Points earned.
_Avoid_: score

**Total**:
A Player's running Points across all Rounds of a Session, including dispute transfers; decides the Winner when the Host ends the game.
_Avoid_: leaderboard

**Dispute**:
A Player's flag that another's Answer fails Validation. Any Player except the submitter may flag while the Round is active. At scoring, flagged Answers are arbitrated by Validation (overriding the Marker's grade), and every resolved dispute moves 3 Points from the losing side to the winning side — upheld: submitter −3, disputer +3; rejected: disputer −3, submitter +3.
_Avoid_: vote, challenge

**Countdown**:
The timer a Round runs on. It starts when the first Answer is submitted; the Host sets its length per Round (default 30 seconds).
_Avoid_: clock, timer

**Winner**:
The Player with the highest Total when the Host ends the game.
