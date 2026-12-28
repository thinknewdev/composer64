; Composer 64 player screen (made by Composer 64). RUN it: title, author, bar counter, three voice
; meters, loops forever, SPACE pauses. The music is the same player as in our games (music.asm).
BARLEN = {barlen}
NBARS = {nbars}
LENGTH = {length}
V3FREE = {v3free}
BARDIG = {bardig}
PAUSETXT = {pausetxt}
mus_zp = $fb
MUS_SFXLOCK = 0
sys_hook = $c3c5
sp = $fd

        * = $0801
        .word (+), 2026
        .null $9e, format("%d", start)
+       .word 0

start   sei
        lda #$7f                ; CIA interrupts off, only the raster interrupt is used
        sta $dc0d
        sta $dd0d
        lda $dc0d
        lda $dd0d
        lda #0
        sta $d020
        sta $d021
        lda #$15                ; screen at $0400, upper case character set
        sta $d018
        ldx #0
-       lda screen,x
        sta $0400,x
        lda screen+256,x
        sta $0500,x
        lda screen+512,x
        sta $0600,x
        lda screen+744,x
        sta $0400+744,x
        inx
        bne -
        lda #<$d800             ; colour RAM: one colour per row
        sta sp
        lda #>$d800
        sta sp+1
        ldx #0
crow    lda rowcol,x
        ldy #39
cfill   sta (sp),y
        dey
        bpl cfill
        clc
        lda sp
        adc #40
        sta sp
        bcc +
        inc sp+1
+       inx
        cpx #25
        bne crow
        lda #0
        sta paused
        sta relcnt
        sta subrow
        sta rowc
        sta rowc+1
        sta lvl
        sta lvl+1
        sta lvl+2
        sta dcnt
        sta dcnt+1
        sta dcnt+2
        lda #1
        sta bar
        lda #$ff
        sta rowc
        sta rowc+1
        sta subrow
        lda $02a6               ; PAL = 1, NTSC = 0 (set by the KERNAL): 50 Hz or 60 Hz calls
        and #1
        eor #1
        jsr mus_init
        lda #0
        jsr mus_play
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #0
        sta $d012
        lda $d011
        and #$7f
        sta $d011
        lda #1
        sta $d01a
        lda #$ff
        sta $d019
        cli
main    jmp main                ; everything happens in the raster interrupt, once per frame

showpause
        lda paused
        beq clear
        ldx #5
-       lda pausedtxt,x
        sta PAUSETXT,x
        dex
        bpl -
        rts
clear   ldx #5
        lda #32
-       sta PAUSETXT,x
        dex
        bpl -
        rts
pausedtxt .byte 16, 1, 21, 19, 5, 4

; SPACE is read once per frame. Real keys chatter for a few milliseconds when they go down or up, so a press only counts
; when the key was seen up for at least 2 frames in a row before it (relcnt), and any frame with the key down starts that count again.
; A key already held when the program starts does not count until it has been let go for 2 frames.
keyscan lda #$7f                ; SPACE: column 7, row 4
        sta $dc00
        lda $dc01
        ldx #$ff
        stx $dc00               ; leave every keyboard column deselected, as the KERNAL does
        and #$10
        bne _up
        lda relcnt              ; key down
        cmp #2
        bcc _dn
        lda paused
        eor #1
        sta paused
        jsr showpause
_dn     lda #0
        sta relcnt
        rts
_up     lda relcnt
        cmp #2
        bcs _kdone
        inc relcnt
_kdone  rts

irq     lda $d019
        sta $d019
        jsr keyscan
        lda paused
        bne _held
        jsr mus_tick
        jsr counters
        jsr meters
        jmp $ea81
_held   lda #0                  ; paused: volume 0, the song stands still
        sta $d418
        jmp $ea81

counters
        lda mus_tick_
        beq _cdone
        inc rowc
        bne +
        inc rowc+1
+       lda rowc
        cmp #<LENGTH
        bne _cstep
        lda rowc+1
        cmp #>LENGTH
        bne _cstep
        lda #0                  ; the song loops
        sta rowc
        sta rowc+1
        sta subrow
        lda #1
        sta bar
        jmp _cdraw
_cstep  inc subrow
        lda subrow
        cmp #BARLEN
        bne _cdraw
        lda #0
        sta subrow
        inc bar
_cdraw  lda bar                 ; three digits
        ldx #48
        sec
-       cmp #100
        bcc +
        sbc #100
        inx
        bne -
+       stx BARDIG
        ldx #48
-       cmp #10
        bcc +
        sbc #10
        inx
        bne -
+       stx BARDIG+1
        clc
        adc #48
        sta BARDIG+2
_cdone  rts

meters  ldx #0
mloop   lda mv_on,x
        beq mzero
        lda mv_gate,x
        and #1
        beq mrel
        lda mv_frame,x
        cmp #1
        bne mhold
        lda #15                 ; a note starts: full, then it falls to its sustain level
        sta lvl,x
        lda #0
        sta dcnt,x
        jmp mdraw
mhold   ldy mv_inst,x
        lda md_i_sr,y
        lsr a
        lsr a
        lsr a
        lsr a
        cmp lvl,x
        bcs mdraw
        inc dcnt,x
        lda dcnt,x
        and #1
        bne mdraw
        dec lvl,x
        jmp mdraw
mrel    lda lvl,x
        beq mdraw
        sec
        sbc #2
        bcs +
        lda #0
+       sta lvl,x
        jmp mdraw
mzero   lda #0
        sta lvl,x
mdraw   lda mrow_lo,x
        sta sp
        lda mrow_hi,x
        sta sp+1
        lda lvl,x
        sta mlev
        ldy #0
mcell   lda #$20
        cpy mlev
        bcs +
        lda #$a0
+       sta (sp),y
        iny
        cpy #16
        bne mcell
        inx
        cpx #3
        bne mloop
        rts

mrow_lo .byte <($0400 + 12 * 40 + 12), <($0400 + 14 * 40 + 12), <($0400 + 16 * 40 + 12)
mrow_hi .byte >($0400 + 12 * 40 + 12), >($0400 + 14 * 40 + 12), >($0400 + 16 * 40 + 12)
paused    .byte 0
mlev      .byte 0
relcnt    .byte 0
subrow    .byte 0
bar       .byte 0
rowc      .word 0
lvl       .fill 3
dcnt      .fill 3
rowcol
{colors}
screen
{screen}
        .include "music.asm"
        .include "data.asm"
