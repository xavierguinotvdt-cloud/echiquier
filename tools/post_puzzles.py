import chess, json, sys
VAL = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}
raw = json.load(open(sys.argv[1]))
out = []
for i, p in enumerate(raw):
    b = chess.Board(p['fen'])
    solver = b.turn
    moves = [chess.Move.from_uci(u) for u in p['moves']]
    # vérification complète de la légalité
    t = b.copy(); ok = True
    for m in moves:
        if m not in t.legal_moves: ok = False; break
        t.push(m)
    if not ok or len(moves) % 2 == 0: continue
    themes = []
    nsolver = (len(moves) + 1) // 2
    first = moves[0]
    if p.get('mate'):
        if not t.is_checkmate(): continue
        themes.append(f"Mat en {nsolver}")
        # mat du couloir
        k = t.king(not solver); last = moves[-1]
        piece = t.piece_at(last.to_square)
        rank_k = chess.square_rank(k)
        if piece and piece.piece_type in (chess.ROOK, chess.QUEEN) and rank_k in (0, 7) and chess.square_rank(last.to_square) == rank_k:
            themes.append("Mat du couloir")
    else:
        themes.append("Gain de matériel")
    # fourchette
    a = b.copy(); a.push(first)
    mover = a.piece_at(first.to_square)
    targets = [sq for sq in a.attacks(first.to_square) if a.piece_at(sq) and a.piece_at(sq).color != solver and VAL[a.piece_at(sq).piece_type] >= 3]
    if mover and len(targets) >= 2 and mover.piece_type in (chess.KNIGHT, chess.PAWN, chess.BISHOP, chess.QUEEN, chess.ROOK):
        if any(VAL[a.piece_at(sq).piece_type] > VAL[mover.piece_type] or a.piece_at(sq).piece_type == chess.KING for sq in targets) or mover.piece_type == chess.KNIGHT:
            themes.append("Fourchette")
    # échec à la découverte
    if a.is_check():
        checkers = a.checkers()
        if first.to_square not in checkers: themes.append("Échec à la découverte")
    # sacrifice
    if len(moves) >= 2 and moves[1].to_square == first.to_square and mover and VAL[mover.piece_type] >= 3:
        cap = b.piece_at(first.to_square)
        if (VAL[cap.piece_type] if cap else 0) < VAL[mover.piece_type]:
            themes.append("Sacrifice")
    if any(m.promotion for m in moves[::2]): themes.append("Promotion")
    mat = sum(VAL[x.piece_type] for x in b.piece_map().values() if x.piece_type != chess.KING)
    if mat <= 26: themes.append("Finale")
    quiet = not b.is_capture(first) and not b.gives_check(first)
    r = 950 + 170 * (nsolver - 1) + (220 if quiet else 0) + (120 if "Sacrifice" in themes else 0) + (60 if "Échec à la découverte" in themes else 0)
    if p.get('mate') == 1 and b.gives_check(first): r -= 150
    r = int(max(600, min(2300, r)) // 10 * 10)
    out.append({"id": "p%04d" % (len(out) + 1), "fen": p['fen'], "moves": p['moves'], "mate": p.get('mate') if p.get('mate') else None, "themes": themes, "rating": r})
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, separators=(',', ':'))
from collections import Counter
print(len(out), Counter(t for p in out for t in p['themes']).most_common(), sorted(p['rating'] for p in out)[::max(1, len(out)//10)])
