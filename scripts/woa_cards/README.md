# Well of Ascension card image cleanup

Turns RAW (DNG) photos of the printed cards into the images in
`client/public/cards/woa/` (full cards) and `woa/art/` (art-only crops).

The clean base-set sheets are the reference: photos are aligned to their frame,
and glare and lamp colour are measured where the frame is known to be black or
white. The linen texture is regular, so it is removed by frequency.

Needs `opencv-python-headless numpy rawpy`. Run from an empty scratch folder
(intermediates are several GB):

    S=<repo>/scripts/woa_cards
    python $S/decode.py "<folder of DNGs>"   # RAW -> linear arrays
    python $S/align.py                       # lock onto the card frame (~2 min)
    python $S/align_items.py                 # redo the four item cards
    python $S/masks.py                       # constant frame areas of the base set
    python $S/restore.py                     # remove glare and colour cast
    python $S/finish.py                      # remove texture, clean panels -> out/
    python $S/export.py                      # write into client/public/cards/woa

`restore.py` and `finish.py` accept card names to redo only those cards.
For new cards, add the photo names and rough corners to `meta.py`.
`export.py` takes its art crop rectangles from the existing images, so a new
card needs a first rough card + art image in place.
