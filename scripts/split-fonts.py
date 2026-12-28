"""fontTools steps for scripts/split-fonts.ts: the CJK slices and slice verification."""

import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont


def parse_ranges(text):
    spans = []
    for part in text.split(","):
        first, _, last = part.strip().removeprefix("U+").partition("-")
        start = int(first, 16)
        spans.append((start, int(last, 16) if last else start))
    return spans


def within(code, spans):
    return any(start <= code <= end for start, end in spans)


def subset_cjk(source, output, unicodes):
    options = subset.Options()
    options.layout_features = ["*"]
    options.flavor = "woff2"
    font = subset.load_font(source, options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)
    subset.save_font(font, output, options)
    print(f"{output.name}: {output.stat().st_size} bytes")


def feature_tags(font):
    if "GSUB" not in font or font["GSUB"].table.FeatureList is None:
        return set()
    return {record.FeatureTag for record in font["GSUB"].table.FeatureList.FeatureRecord}


def verify_style(source, directory, slices):
    original = TTFont(source)
    cmap = original.getBestCmap()
    covered = {}
    tags = set()
    for slice in slices:
        path = directory / f"{source.stem}-{slice['suffix']}.woff2"
        font = TTFont(path)
        spans = parse_ranges(slice["unicodeRange"])
        tags |= feature_tags(font)
        for code, glyph in font.getBestCmap().items():
            if not within(code, spans):
                raise SystemExit(f"{path.name}: U+{code:04X} is outside {slice['unicodeRange']}")
            if code in covered:
                raise SystemExit(f"{path.name}: U+{code:04X} is also in {covered[code]}")
            if code not in cmap:
                raise SystemExit(f"{path.name}: U+{code:04X} is not in the source font")
            covered[code] = path.name
            width, expected = font["hmtx"][glyph][0], original["hmtx"][cmap[code]][0]
            if width != expected:
                raise SystemExit(f"{path.name}: U+{code:04X} advances {width}, source {expected}")
    missing = sorted(set(cmap) - set(covered))
    if missing:
        raise SystemExit(f"{source.name}: {len(missing)} characters missing, first U+{missing[0]:04X}")
    variants = {tag for tag in feature_tags(original) if tag.startswith("cv")}
    lost = sorted(variants - tags)
    if lost:
        raise SystemExit(f"{source.name}: character variants lost: {lost}")
    text_tags = feature_tags(TTFont(directory / f"{source.stem}-text.woff2"))
    absent = sorted(tag for tag in variants if int(tag[2:]) <= 66 and tag not in text_tags)
    if absent:
        raise SystemExit(f"{source.name}: character variants missing from text: {absent}")
    print(f"{source.stem}: {len(cmap)} characters, widths equal, {len(variants)} cv features kept")


def main():
    source_directory, target_directory, data = Path(sys.argv[1]), Path(sys.argv[2]), json.loads(sys.argv[3])
    styles, slices = [style["name"] for style in data["styles"]], data["slices"]
    cjk = next(slice for slice in slices if slice["suffix"] == "cjk")
    spans = parse_ranges(cjk["unicodeRange"])
    for style in styles:
        source = source_directory / f"{style}.woff2"
        unicodes = sorted(code for code in TTFont(source).getBestCmap() if within(code, spans))
        subset_cjk(source, target_directory / f"{style}-cjk.woff2", unicodes)
    for style in styles:
        verify_style(source_directory / f"{style}.woff2", target_directory, slices)


if __name__ == "__main__":
    main()
