# Anatomy models

The `*.js` files in this folder are 3D anatomy models for education. They are not suitable for
diagnosis or any clinical decision.

**Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/

**Credit** (keep it wherever the models are shown; the simulations print it below the exercise):

> BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution 4.0
> International. Prepared for the web by human-atlas, open-anatomy-3d and A Bússola MED.

**Source:** the npm package `abussola-med-models` 1.2.0 (CC BY 4.0), which adapts
[BodyParts3D 4.0](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/desc.html), an adult male
reference body.

**Changes made for EDUMED** (`simulyatsiya/tools/build_models.py`): cropped to four body regions,
smoothed, simplified and packed; clothing, sheets, supports and the tourniquet added. Some
superficial veins were moved closer to the skin. The source has no nerves of the limbs:
n. medianus, n. radialis, n. axillaris and n. ischiadicus were modelled here along their usual
course between the bones and muscles. The source has the abdominal wall as one sheet: here it is
divided into m. rectus abdominis and m. obliquus externus along their usual borders, with
linea alba, linea semilunaris and intersectiones tendineae modelled on it.
