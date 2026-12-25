import chess, chess.engine, random, json, sys, time
SF='/tmp/sf16/src/stockfish'
eng=chess.engine.SimpleEngine.popen_uci(SF); eng.configure({'Threads':1,'Hash':128})
weak=chess.engine.SimpleEngine.popen_uci(SF); weak.configure({'Threads':1,'Hash':32})
VAL={chess.PAWN:1,chess.KNIGHT:3,chess.BISHOP:3,chess.ROOK:5,chess.QUEEN:9,chess.KING:0}
def mat(b,c): return sum(VAL[p.piece_type] for p in b.piece_map().values() if p.color==c)
def score(info,pov):
    s=info['score'].pov(pov)
    if s.is_mate(): m=s.mate(); return (100000-abs(m)*100)*(1 if m>0 else -1), m
    return s.score(), None
D=16
def mpv(b,n=2,depth=D):
    return eng.analyse(b,chess.engine.Limit(depth=depth),multipv=n)
def unique(b,pov):
    infos=mpv(b,2)
    if len(infos)==0: return None
    s1,m1=score(infos[0],pov); mv=infos[0]['pv'][0]
    if len(infos)==1: return mv,s1,m1
    s2,m2=score(infos[1],pov)
    if m1 is not None and m1>0:
        if m2 is not None and m2>0: return None  # several mates
        return mv,s1,m1
    if s1>=200 and s2<=s1-250 and s2<=150: return mv,s1,m1
    return None
out=[]; seen=set()
target=int(sys.argv[1]); t0=time.time()
while len(out)<target:
    b=chess.Board()
    skill=random.choice([2,4,6,8,10])
    weak.configure({'Skill Level':skill})
    for ply in range(random.randint(4,9)):
        infos=eng.analyse(b,chess.engine.Limit(depth=8),multipv=4)
        b.push(random.choice(infos)['pv'][0])
    prev=None
    while not b.is_game_over() and b.ply()<140:
        pov=b.turn
        # evaluate before opponent move: done via previous
        r=weak.play(b,chess.engine.Limit(depth=random.randint(4,10)))
        before=eng.analyse(b,chess.engine.Limit(depth=12))
        b.push(r.move)
        if b.is_game_over(): break
        solver=b.turn
        sb,_=score(before,solver)   # eval for solver before blunder
        quick=eng.analyse(b,chess.engine.Limit(depth=10))
        sq,mq=score(quick,solver)
        if not (sq-sb>=200 and sb<=120 and sq>=220): continue
        key=b.board_fen()
        if key in seen: continue
        # build line
        bb=b.copy(); line=[]; mate=None; ok=True
        start_mat=mat(bb,solver)-mat(bb,not solver)
        for step in range(4):
            u=unique(bb,solver)
            if u is None:
                if step==0: ok=False
                break
            mv,s1,m1=u
            if step==0 and m1 is not None: mate=m1
            line.append(mv.uci()); bb.push(mv)
            if bb.is_checkmate(): break
            if mate is None and step>=0:
                # stop once material gained and position quiet-ish
                gain=(mat(bb,solver)-mat(bb,not solver))-start_mat
                if gain>=2 and not bb.is_check() and step>=1: break
            rep=eng.play(bb,chess.engine.Limit(depth=D)).move
            line.append(rep.uci()); bb.push(rep)
        if not ok or not line: continue
        if line and len(line)%2==0: line=line[:-1]
        if mate is not None and not bb.is_checkmate():
            # replay to check mate reached within line
            t=b.copy()
            for u_ in line: t.push(chess.Move.from_uci(u_))
            if not t.is_checkmate(): continue
        t=b.copy()
        for u_ in line: t.push(chess.Move.from_uci(u_))
        gain=(mat(t,solver)-mat(t,not solver))-start_mat
        if mate is None and gain<2:
            ev=eng.analyse(t,chess.engine.Limit(depth=14)); se,_=score(ev,solver)
            if se<250: continue
        seen.add(key)
        out.append({'fen':b.fen(),'moves':line,'mate':mate})
        print(len(out),round(time.time()-t0),b.fen(),line,mate,flush=True)
        json.dump(out,open('puzzles_raw2.json','w'))
eng.quit(); weak.quit()
