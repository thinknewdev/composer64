; music.asm - Think New Games C64 framework: SID music player for data made by sidmusic.py.
;
; Include it after your code (it is NOT in tng64.asm, so games without music pay nothing),
; followed by the generated song data:
;       .include "music.asm"
;       .include "music_<game>.asm"      ; from shared/tools/sidmusic.py build
;
;   mus_install  hook the player into the library IRQ (sys_hook, 60 Hz KERNAL tick on PAL and
;                NTSC) and call mus_init for that rate. Call after sys_init. If your game already
;                uses sys_hook, call mus_init with A=1 and jsr mus_tick from your own hook instead.
;   mus_init     A = call rate: 0 = 50 Hz (PAL frame/raster IRQ), 1 = 60 Hz (KERNAL IRQ, NTSC frame).
;                Tempo is exact at either rate. Picks PAL or NTSC tuning from $02a6.
;   mus_play     A = song number: start it now from the top (stops the current one)
;   mus_stop     silence the music voices now
;   mus_fade     A = calls per volume step (e.g. 6 = 1.5 s at 60 Hz): fade out, then stop
;   mus_change   A = song: quick fade out (mus_xfade calls per step), then start the song.
;                Use it for mood switches (explore -> urgent -> critical). Same song = no-op.
;   mus_tick     one player step. Call once per IRQ/frame (mus_install does it for you).
;   mus_song     current song ($ff = none)      mus_loops  times voice 1 wrapped to the loop point
;   mus_maxvol   volume 0-15 (default 15)       mus_xfade  calls per step for mus_change (default 2)
;
; Sound effects: sound.asm plays on voice 3. In a 3-voice song the player stops writing voice 3
; while sfx_timer is non zero (the effect borrows it) and restores the voice when the effect ends.
; 2-voice songs (sidmusic --voices 2) never touch voice 3. Set MUS_SFXLOCK = 0 to drop the check.
;
; Cost: about 1 KB of code + 384 bytes of tuning tables, 2 zero page bytes (mus_zp, default $3b),
; ~70 bytes of variables. CPU: typically 6-10 rasterlines a frame, worst case ~17 (sidmusic check
; measures every song on the real player; see shared/tools/SIDMUSIC.md).
;
; Pattern bytes:  $00 end   $01-$60 note (index 1 = C-0)   $61 rest   $80-$bf duration 1-64 rows
;                 $c0-$df instrument   $e0-$ef chord (arpeggio) shape, $e0 = none
; Instrument flags: 1 hard restart, 2 drum (gate off after the transient), 4 legato (a new
; note on the same instrument while the gate is on only changes the pitch: smooth pads).
; Order lists:    pattern numbers, $ff <pos> = jump to pos (the loop point).

.weak                           ; defaults; a game or wrapper may define its own values
MUS_SFXLOCK = 1
mus_zp      = $3b
.endweak

; ------------------------------------------------------------------ API
mus_install
        lda #1
        jsr mus_init
        sei
        lda #<mus_tick
        sta sys_hook
        lda #>mus_tick
        sta sys_hook+1
        cli
        rts

mus_init
        and #1
        sta mus_rate
        lda #0
        sta mus_tofs
        lda $02a6               ; PAL/NTSC flag set by the KERNAL (and by PSID players)
        and #1
        bne +
        lda #96                 ; NTSC tuning table
        sta mus_tofs
+       lda #15
        sta mus_maxvol
        lda #2
        sta mus_xfade
        lda #$ff
        sta mus_song
        ; fall through
mus_stop
        php
        sei
        jsr mus_stop_
        plp
        rts
mus_stop_
        lda #0
        sta mus_state
        sta mus_fspd
        ldx #2
-       lda mv_on,x
        beq +
        ldy mus_sidofs,x
        lda mv_gate,x
        and #$fe
        sta mv_gate,x
.if MUS_SFXLOCK != 0
        jsr mus_canwrite
        bcc +
.endif
        sta $d404,y
+       lda #0
        sta mv_on,x
        dex
        bpl -
        lda #0
        sta $d417
        lda #$0f
        sta $d418
        rts

mus_fade
        php
        sei
        sta mus_fspd
        sta mus_fcnt
        lda #$ff
        sta mus_next
        plp
        rts

mus_change
        php
        sei
        jsr mus_change_
        plp
        rts
mus_change_
        cmp mus_song
        bne +
        ldx mus_state
        beq +
        ldx mus_fspd            ; same song, playing, not fading: nothing to do
        bne +
        rts
+       ldx mus_state
        bne +
        jmp mus_play_           ; nothing playing: start at once
+       sta mus_next
        lda mus_xfade
        sta mus_fspd
        sta mus_fcnt
        rts

mus_play
        php
        sei
        jsr mus_play_
        plp
        rts
mus_play_
        pha
        jsr mus_stop_
        pla
        cmp md_nsongs
        bcc +
        rts
+       sta mus_song
        tax
        lda mus_rate
        bne +
        lda md_spd50_lo,x
        ldy md_spd50_hi,x
        jmp ++
+       lda md_spd60_lo,x
        ldy md_spd60_hi,x
+       sta mus_spd
        sty mus_spd+1
        asl a
        sta mus_spd2
        tya
        rol a
        sta mus_spd2+1
        sec                     ; acc = -spd: the first tick happens on the first call
        lda #0
        sbc mus_spd
        sta mus_acc
        lda #0
        sbc mus_spd+1
        sta mus_acc+1
        lda md_fcut,x
        sta mus_fbase
        lda md_fres,x
        sta mus_fres
        lda md_fmode,x
        sta mus_fmode
        lda md_fswp,x
        sta mus_fswp
        sta mus_fscnt
        lda md_fdep,x
        sta mus_fdep
        lda #0
        sta mus_flfo
        sta mus_fdir
        sta mus_loops
        sta mus_fc
        sta mus_fc+1
        lda mus_maxvol
        sta mus_vol
        lda md_vmask,x
        sta mt_m
        ; per-voice set up
        lda md_ord0_lo,x
        sta mv_ordlo
        lda md_ord0_hi,x
        sta mv_ordhi
        lda md_ord1_lo,x
        sta mv_ordlo+1
        lda md_ord1_hi,x
        sta mv_ordhi+1
        lda md_ord2_lo,x
        sta mv_ordlo+2
        lda md_ord2_hi,x
        sta mv_ordhi+2
        ldx #0
-       lsr mt_m
        lda #0
        rol a
        sta mv_on,x
        lda #$ff                ; order position: first read moves to 0
        sta mv_ordpos,x
        lda #1
        sta mv_rows,x
        sta mv_dur,x
        lda #0
        sta mv_inst,x
        sta mv_chord,x
        sta mv_gate,x
        sta mv_frame,x
        sta mv_pat,x             ; empty pattern: reading it moves to the first order entry
        lda #>mus_empty
        sta mv_pathi,x
        lda #<mus_empty
        sta mv_patlo,x
        inx
        cpx #3
        bne -
        lda #1
        sta mus_state
        rts

; ------------------------------------------------------------------ one step
mus_tick
        lda mus_state
        bne +
        rts
+       inc mus_fc
        bne +
        inc mus_fc+1
+       clc                     ; tempo: a row every time the 16-bit accumulator wraps
        lda mus_acc
        adc mus_spd
        sta mus_acc
        lda mus_acc+1
        adc mus_spd+1
        sta mus_acc+1
        lda #0
        rol a
        sta mus_tick_
        clc                     ; hard restart window: the next row starts within 2 calls
        lda mus_acc
        adc mus_spd2
        lda mus_acc+1
        adc mus_spd2+1
        lda #0
        rol a
        sta mus_soon
        ; fade
        lda mus_fspd
        beq _nofade
        dec mus_fcnt
        bne _nofade
        sta mus_fcnt
        dec mus_vol
        bpl _nofade
        lda mus_next
        cmp #$ff
        bne +
        jmp mus_stop_
+       jmp mus_play_
_nofade
        ldx #0
        jsr mus_voice
        ldx #1
        jsr mus_voice
        ldx #2
        jsr mus_voice
        ; filter: base cutoff + slow triangle sweep
        lda mus_fswp
        beq _fset
        dec mus_fscnt
        bne _fset
        sta mus_fscnt
        lda mus_fdir
        bne +
        inc mus_flfo
        lda mus_flfo
        cmp mus_fdep
        bcc _fset
        inc mus_fdir
        bne _fset
+       dec mus_flfo
        bne _fset
        dec mus_fdir
_fset   clc
        lda mus_fbase
        adc mus_flfo
        sta $d416
        lda mus_fres
.if MUS_SFXLOCK != 0
        ldx sfx_timer
        beq +
        and #$fb                ; the effect on voice 3 is never filtered
+
.endif
        sta $d417
        lda mus_vol
        bpl +
        lda #0
+       ora mus_fmode
        sta $d418
        rts

; ------------------------------------------------------------------ one voice (X = 0-2)
mus_voice
        lda mv_on,x
        bne +
        rts
+       lda mus_tick_
        beq _frame
        dec mv_rows,x
        bne _frame
        jsr mus_events
_frame  ldy mus_sidofs,x
        ; hard restart: gate off and ADSR 0 just before the next note
        lda mv_rows,x
        cmp #1
        bne _nohr
        lda mus_soon
        beq _nohr
        lda mus_tick_
        bne _nohr
        lda mv_gate,x
        lsr a
        bcc _nohr
        ldy mv_inst,x
        lda md_i_flags,y
        lsr a
        bcc _nohr0
        lda mv_gate,x
        and #$fe
        sta mv_gate,x
        ldy mus_sidofs,x
.if MUS_SFXLOCK != 0
        jsr mus_canwrite
        bcc _nohr0
.endif

        lda #0
        sta $d405,y
        sta $d406,y
_nohr0  ldy mus_sidofs,x
_nohr
        ; frequency: transient (drum start), else note + chord step (+ vibrato)
        lda mv_frame,x
        cmp #$ff
        beq +
        inc mv_frame,x
+       sty mt_y
        lda mv_tleft,x
        beq _note
        ldy mv_inst,x
        dec mv_tleft,x          ; inside the transient: fixed frequency, sliding
        bne +
        lda md_i_flags,y        ; last transient frame: drums gate off from the next frame
        and #2
        beq +
        lda mv_gate,x
        and #$fe
        sta mv_gate,x
+       clc
        lda mv_tfq,x
        sta mt_flo+1
        adc md_i_tsl,y
        sta mv_tfq,x
        lda #0
        sta mt_flo
        lda md_i_twv,y
        ora #1
        sta mt_ctl
        lda #1                  ; pulse width may matter for the transient wave
        sta mt_pwch
        jmp _write
_note   lda mv_chord,x
        beq _nochord
        sta mt_m
        asl a
        asl a
        adc mv_cpos,x
        tay
        lda md_ch_off,y
        clc
        adc mv_note,x
        sta mt_n
        inc mv_cpos,x
        lda mv_cpos,x
        ldy mt_m
        cmp md_ch_len,y
        bcc +
        lda #0
        sta mv_cpos,x
+       lda mt_n
        jmp _freq
_nochord
        lda mv_note,x
_freq   clc
        adc mus_tofs
        tay
        lda mus_flo,y
        sta mt_flo
        lda mus_fhi,y
        sta mt_flo+1
        ; vibrato: centred triangle; step mv_vd per frame (set when the note starts)
        lda mv_vd,x
        beq _novib
        ldy mv_inst,x
        lda mv_frame,x
        cmp md_i_vdel,y
        bcc _novib
        lda mv_vdir,x
        bne _vdown
        clc
        lda mv_vofs,x
        adc mv_vd,x
        sta mv_vofs,x
        bcc _vcnt
        inc mv_vofshi,x
        bcs _vcnt
_vdown  sec
        lda mv_vofs,x
        sbc mv_vd,x
        sta mv_vofs,x
        bcs _vcnt
        dec mv_vofshi,x
_vcnt   dec mv_vcnt,x
        bne +
        lda md_i_vspd,y
        sta mv_vcnt,x
        lda mv_vdir,x
        eor #1
        sta mv_vdir,x
+       clc
        lda mt_flo
        adc mv_vofs,x
        sta mt_flo
        lda mt_flo+1
        adc mv_vofshi,x
        sta mt_flo+1
_novib  lda mv_gate,x
        sta mt_ctl
_write  ; pulse width sweep, bouncing between $200 and $e00
        lda mv_pws,x
        beq _pwdone
        sta mt_pwch
        bmi _pwneg
        clc
        adc mv_pwlo,x
        sta mv_pwlo,x
        bcc +
        inc mv_pwhi,x
+       lda mv_pwhi,x
        cmp #$0e
        bcc _pwdone
        bcs _pwflip
_pwneg  clc
        adc mv_pwlo,x
        sta mv_pwlo,x
        bcs +
        dec mv_pwhi,x
+       lda mv_pwhi,x
        cmp #$02
        bcs _pwdone
_pwflip lda mv_pws,x
        eor #$ff
        clc
        adc #1
        sta mv_pws,x
_pwdone ldy mt_y
.if MUS_SFXLOCK != 0
        jsr mus_canwrite
        bcc _skip
.endif

        lda mt_flo
        sta $d400,y
        lda mt_flo+1
        sta $d401,y
        lda mt_ctl
        sta $d404,y
        lda mt_pwch
        beq _skip
        lda #0
        sta mt_pwch
        lda mv_pwlo,x
        sta $d402,y
        lda mv_pwhi,x
        sta $d403,y
_skip   rts

; C = 1 if voice X may write the SID now. Voice 3 is skipped while an effect plays, and its
; envelope is set again on the first call after the effect ends. Keeps A, X, Y.
mus_canwrite
.if MUS_SFXLOCK != 0
        cpx #2
        bne _cw1
        pha
        lda sfx_timer
        beq +
        lda #1
        sta mus_lent
        pla
        clc
        rts
+       lda mus_lent
        beq +
        lda #0
        sta mus_lent
        sty mt_t
        ldy mv_inst+2
        lda md_i_ad,y
        sta $d413
        lda md_i_sr,y
        sta $d414
        lda #1                  ; the effect changed the pulse width too
        sta mt_pwch
        ldy mt_t
+       pla
.endif
_cw1    sec
        rts

; ------------------------------------------------------------------ pattern events (X = voice)
mus_events
        lda mv_patlo,x
        sta mus_zp
        lda mv_pathi,x
        sta mus_zp+1
        ldy mv_pat,x
_ev     lda (mus_zp),y
        iny
        cmp #$61
        bcc _evnote
        beq _evrest
        cmp #$c0
        bcs _evic
        and #$3f                ; $80-$bf duration
        clc
        adc #1
        sta mv_dur,x
        jmp _ev
_evic   cmp #$e0
        bcs _evch
        and #$1f
        sta mv_inst,x
        jmp _ev
_evch   and #$0f
        sta mv_chord,x
        jmp _ev
_evrest tya
        sta mv_pat,x
        lda mv_dur,x
        sta mv_rows,x
        lda mv_gate,x
        and #$fe
        sta mv_gate,x
        rts
_evnote cmp #0
        bne _trig
        ; end of pattern: next order entry
        lda mv_ordlo,x
        sta mus_zp
        lda mv_ordhi,x
        sta mus_zp+1
        inc mv_ordpos,x
        ldy mv_ordpos,x
        lda (mus_zp),y
        cmp #$ff
        bne +
        iny                     ; $ff <pos>: loop
        lda (mus_zp),y
        sta mv_ordpos,x
        tay
        lda mus_fc
        sta mv_loopf,x
        lda mus_fc+1
        sta mv_loopfh,x
        cpx #0
        bne ++
        inc mus_loops
+       ; (falls in from both paths with the order byte read at Y)
+       lda (mus_zp),y
        tay
        lda md_pat_lo,y
        sta mv_patlo,x
        sta mus_zp
        lda md_pat_hi,y
        sta mv_pathi,x
        sta mus_zp+1
        ldy #0
        jmp _ev
_trig   sec
        sbc #1
        sta mv_note,x
        tya
        sta mv_pat,x
        lda mv_dur,x
        sta mv_rows,x
        lda #0
        sta mv_cpos,x
        ldy mv_inst,x           ; legato: same instrument, gate still on -> new pitch only
        lda md_i_flags,y
        and #4
        beq _attack
        tya
        cmp mv_pinst,x
        bne _attack
        lda mv_gate,x
        lsr a
        bcc _attack
        rts
_attack tya
        sta mv_pinst,x
        lda #0
        sta mv_frame,x
        sta mv_vofs,x
        sta mv_vofshi,x
        sta mv_vdir,x
        ldy mv_inst,x
        lda md_i_vspd,y
        lsr a
        adc #0
        sta mv_vcnt,x
        lda md_i_tfq,y
        sta mv_tfq,x
        lda md_i_tfr,y
        sta mv_tleft,x
        lda #1
        sta mt_pwch
        lda md_i_pws,y
        sta mv_pws,x
        lda md_i_pwlo,y
        sta mv_pwlo,x
        lda md_i_pwhi,y
        sta mv_pwhi,x
        lda md_i_vdep,y         ; vibrato step = freq high byte >> (depth - 1)
        beq +
        sta mt_m
        sty mt_t
        lda mv_note,x
        clc
        adc mus_tofs
        tay
        lda mus_fhi,y
        ldy mt_t
-       dec mt_m
        beq ++
        lsr a
        bne -
+       lda #0
+       sta mv_vd,x
        lda md_i_wave,y
        ora #1
        sta mv_gate,x
        lda md_i_ad,y
        sta mt_m
        lda md_i_sr,y
        ldy mus_sidofs,x
.if MUS_SFXLOCK != 0
        jsr mus_canwrite
        bcc +
.endif
        sta $d406,y
        lda mt_m
        sta $d405,y
        lda mv_gate,x            ; gate off then on: the envelope restarts even without
        and #$fe                ; a hard restart
        sta $d404,y
+       rts

; ------------------------------------------------------------------ tables and variables
mus_sidofs .byte 0, 7, 14
mus_empty  .byte 0
; Note index 0 = C-0 (MIDI 12). PAL clock 985248 Hz, then NTSC clock 1022727 Hz. A-4 = 440 Hz.
mus_flo
        .byte $16, $27, $39, $4b, $5f, $74, $8a, $a1, $ba, $d4, $f0, $0e, $2d, $4e, $71, $96
        .byte $be, $e7, $14, $42, $74, $a9, $e0, $1b, $5a, $9c, $e2, $2d, $7b, $cf, $27, $85
        .byte $e8, $51, $c1, $37, $b4, $38, $c4, $59, $f7, $9d, $4e, $0a, $d0, $a2, $81, $6d
        .byte $67, $70, $89, $b2, $ed, $3b, $9c, $13, $a0, $45, $02, $da, $ce, $e0, $11, $64
        .byte $da, $76, $39, $26, $40, $89, $04, $b4, $9c, $c0, $23, $c8, $b4, $eb, $72, $4c
        .byte $80, $12, $08, $68, $39, $80, $45, $90, $68, $d6, $e3, $99, $00, $24, $10, $ff
        .byte $0c, $1c, $2d, $3f, $52, $66, $7b, $92, $aa, $c3, $de, $fa, $18, $38, $5a, $7e
        .byte $a4, $cc, $f7, $24, $54, $86, $bc, $f5, $31, $71, $b4, $fc, $48, $98, $ed, $48
        .byte $a7, $0c, $78, $e9, $62, $e2, $69, $f8, $90, $30, $db, $8f, $4e, $19, $f0, $d3
        .byte $c4, $c3, $d1, $f0, $1f, $61, $b6, $1e, $9d, $32, $df, $a6, $88, $86, $a3, $e0
        .byte $3f, $c2, $6b, $3d, $3a, $64, $be, $4c, $0f, $0c, $46, $bf, $7d, $84, $d6, $7a
        .byte $73, $c8, $7d, $97, $1e, $18, $8b, $7f, $fb, $07, $ac, $f4, $e7, $8f, $f9, $2f
mus_fhi
        .byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $02, $02, $02, $02, $02
        .byte $02, $02, $03, $03, $03, $03, $03, $04, $04, $04, $04, $05, $05, $05, $06, $06
        .byte $06, $07, $07, $08, $08, $09, $09, $0a, $0a, $0b, $0c, $0d, $0d, $0e, $0f, $10
        .byte $11, $12, $13, $14, $15, $17, $18, $1a, $1b, $1d, $1f, $20, $22, $24, $27, $29
        .byte $2b, $2e, $31, $34, $37, $3a, $3e, $41, $45, $49, $4e, $52, $57, $5c, $62, $68
        .byte $6e, $75, $7c, $83, $8b, $93, $9c, $a5, $af, $b9, $c4, $d0, $dd, $ea, $f8, $ff
        .byte $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $02, $02, $02, $02
        .byte $02, $02, $02, $03, $03, $03, $03, $03, $04, $04, $04, $04, $05, $05, $05, $06
        .byte $06, $07, $07, $07, $08, $08, $09, $09, $0a, $0b, $0b, $0c, $0d, $0e, $0e, $0f
        .byte $10, $11, $12, $13, $15, $16, $17, $19, $1a, $1c, $1d, $1f, $21, $23, $25, $27
        .byte $2a, $2c, $2f, $32, $35, $38, $3b, $3f, $43, $47, $4b, $4f, $54, $59, $5e, $64
        .byte $6a, $70, $77, $7e, $86, $8e, $96, $9f, $a8, $b3, $bd, $c8, $d4, $e1, $ee, $fd

mus_vars
mus_state   .byte 0     ; 0 stopped, 1 playing
mus_song    .byte $ff
mus_next    .byte $ff   ; song to start after the fade ($ff = stop)
mus_rate    .byte 0
mus_tofs    .byte 0
mus_maxvol  .byte 15
mus_xfade   .byte 2
mus_vol     .byte 15
mus_fspd    .byte 0
mus_fcnt    .byte 0
mus_spd     .word 0
mus_spd2    .word 0
mus_acc     .word 0
mus_tick_   .byte 0
mus_soon    .byte 0
mus_loops   .byte 0
mus_fc      .word 0     ; calls since the song started
mus_lent    .byte 0     ; voice 3 lent to a sound effect
mus_fbase   .byte 0
mus_fres    .byte 0
mus_fmode   .byte 0
mus_fswp    .byte 0
mus_fscnt   .byte 0
mus_fdep    .byte 0
mus_flfo    .byte 0
mus_fdir    .byte 0
mt_m        .byte 0     ; scratch (not zero page: only mus_zp is)
mt_n        .byte 0
mt_t        .byte 0
mt_y        .byte 0
mt_ctl      .byte 0
mt_pwch     .byte 0     ; non zero: write the pulse width this call
mt_flo      .word 0
mt_d        .word 0
mv_on        .fill 3
mv_ordlo     .fill 3
mv_ordhi     .fill 3
mv_ordpos    .fill 3
mv_patlo     .fill 3
mv_pathi     .fill 3
mv_pat       .fill 3
mv_rows      .fill 3
mv_dur       .fill 3
mv_inst      .fill 3
mv_chord     .fill 3
mv_cpos      .fill 3
mv_note      .fill 3
mv_frame     .fill 3
mv_gate      .fill 3
mv_tfq       .fill 3
mv_pwlo      .fill 3
mv_pwhi      .fill 3
mv_pws       .fill 3
mv_vofs      .fill 3
mv_vofshi    .fill 3
mv_vd        .fill 3
mv_tleft     .fill 3
mv_pinst     .fill 3     ; instrument of the last attack (legato check)
mv_vdir      .fill 3
mv_vcnt      .fill 3
mv_loopf     .fill 3     ; mus_fc when each voice last wrapped (loop checks)
mv_loopfh    .fill 3
mus_vars_end
