import { QRCode } from "react-qr-code";
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { Modal, Button } from '@mantine/core';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';

import { BASE_URL } from '../config';

/**
 * LabelField Component
 * Renders either static text or an editable native input/textarea.
 *
 * Editable fields use the `plain-field` class (see App.modules.css) which
 * replicates Bootstrap's old `.form-control-plaintext` reset so the on-screen
 * editing preview stays visually identical to the printed static labels.
 */
const LabelField = ({ isEditable, value, placeholder, className, as, rows, onChange, autoGrow, style, onFocus, onBlur }) => {
    const autoResize = useCallback((node) => {
        if (node && autoGrow) {
            node.style.height = 'auto';
            const styles = window.getComputedStyle(node);
            const borderY = parseFloat(styles.borderTopWidth) + parseFloat(styles.borderBottomWidth);
            node.style.height = `${node.scrollHeight + borderY}px`;
        }
    }, [value, autoGrow]);

    if (!isEditable) {
        // Static labels render as plain DOM, so the Obv:/Rev: line prefixes get
        // bolded for the printed label (textareas can't style substrings).
        const lines = String(value || '').split('\n');
        return (
            <p className={`${className} static-label`} style={style}>
                {lines.map((line, i) => {
                    const m = /^(Obv:|Rev:|Mint:|Ruler:)\s*(.*)$/i.exec(line);
                    return (
                        <span key={i}>
                            {m ? <><strong>{m[1]}</strong>{m[2] ? ' ' + m[2] : ''}</> : line}
                            {i < lines.length - 1 ? '\n' : ''}
                        </span>
                    );
                })}
            </p>
        );
    }

    const fieldClassName = `plain-field ${className}`;

    if (as === 'textarea') {
        return (
            <textarea
                ref={autoGrow ? autoResize : undefined}
                placeholder={placeholder}
                value={value}
                rows={autoGrow ? 1 : rows}
                className={fieldClassName}
                onChange={onChange}
                onFocus={onFocus}
                onBlur={onBlur}
                style={style}
            />
        );
    }

    return (
        <input
            type="text"
            placeholder={placeholder}
            value={value}
            className={fieldClassName}
            onChange={onChange}
            style={style}
        />
    );
};

/**
 * FrontLabelContainer Component
 */
import { abbreviate, DETAILS_ABBREV_LINES, DETAILS_COMPACT_LINES } from '../utils/condenseDetails';

const FrontLabelContainer = ({ isEditable, year, setYear, issuer, setIssuer, denomination, setDenomination, grade, setGrade, gradeDetails, setGradeDetails, mintage, setMintage, reference, setReference, details, setDetails, marksPicture, marks, detailsWidth = 45, setDetailsWidth, ocreId = "" }) => {
    const labelRef = useRef(null);
    const [detailsFocused, setDetailsFocused] = useState(false);

    // Presentation-only adaptation of the details text, LINE-based: a hidden
    // probe with identical typography measures the FULL text, then the
    // abbreviated text. Ladder: full words while they fit the details box ->
    // abbreviated words if that still fits -> abbreviated + compact (5cqw)
    // font otherwise. The stored value always keeps the full wording — only
    // this render adapts.
    const [detailsMode, setDetailsMode] = useState('full');
    const probeRef = useRef(null);
    // The probe measures text with whatever font is active at the time —
    // at mount that's often a fallback (the Fira families arrive from
    // Google Fonts asynchronously), which wraps wider and over-triggers
    // the abbreviation. Re-run the ladder every time a font batch finishes
    // loading so the decision is made with the real typography.
    const [fontsTick, setFontsTick] = useState(0);
    useEffect(() => {
        let alive = true;
        document.fonts.ready.then(() => { if (alive) setFontsTick(t => t + 1); });
        const onLoadingDone = () => { if (alive) setFontsTick(t => t + 1); };
        document.fonts.addEventListener('loadingdone', onLoadingDone);
        return () => {
            alive = false;
            document.fonts.removeEventListener('loadingdone', onLoadingDone);
        };
    }, []);
    // Ancients are always laid out at 90% — independent of the persisted
    // detailsWidth, so static labels honor it without needing a re-edit.
    const effectiveDetailsWidth = ocreId ? 90 : detailsWidth;
    const isAncient = !!ocreId;
    const marksCount = marks ? marks.length : 0;

    useLayoutEffect(() => {
        const probe = probeRef.current;
        if (!probe) return;
        probe.classList.remove('compact', 'small');
        const measure = (text) => {
            probe.textContent = text;
            const lh = parseFloat(window.getComputedStyle(probe).lineHeight) || 1;
            return Math.max(1, Math.round(probe.scrollHeight / lh));
        };
        // Thresholds: how many lines the details box actually holds, plus the
        // same +1/+2 margin the original 7-row box's hardcoded constants
        // (8/9) carried. Ancients measure their real capacity — the box
        // extends down to the mintage's lower edge, so the ladder relaxes to
        // match and tightens back automatically when a marks row steals a
        // line. Non-ancients keep the constants (7-row box, unchanged).
        //
        // Ancient ladder rungs: full @6cqw while the text leaves at least a
        // line of air -> full words @5.5cqw once the text fills the box
        // (shrinks the type a notch instead of shortening) -> abbreviated
        // words @5.5cqw -> abbreviated + compact (5cqw) as the last resort.
        let abbrevAt = DETAILS_ABBREV_LINES;
        let compactAt = DETAILS_COMPACT_LINES;
        let boxHeight = 0;
        if (isAncient) {
            const label = labelRef.current;
            const field = label && label.querySelector('.details-stack-container .details');
            if (label && field) {
                const stack = field.offsetParent;
                const fieldTop = field.offsetTop + (stack && stack !== label ? stack.offsetTop : 0);
                boxHeight = label.offsetHeight - 0.14 * label.offsetWidth - fieldTop;
                const lh = parseFloat(window.getComputedStyle(probe).lineHeight) || 1;
                const capacity = Math.max(1, Math.floor(boxHeight / lh));
                abbrevAt = capacity + 1;
                compactAt = capacity + 2;
            }
        }
        let next = 'full';
        if (isAncient && boxHeight > 0) {
            const fullLines = measure(details);
            if (fullLines >= abbrevAt - 1) {
                // Text fills the box at full size — drop a font rung before
                // reaching for abbreviations.
                probe.classList.add('small');
                const lhSmall = parseFloat(window.getComputedStyle(probe).lineHeight) || 1;
                const capacitySmall = Math.max(1, Math.floor(boxHeight / lhSmall));
                if (measure(details) <= capacitySmall) next = 'small';
                else if (measure(abbreviate(details)) <= capacitySmall) next = 'small-abbrev';
                else {
                    probe.classList.remove('small');
                    probe.classList.add('compact');
                    next = 'compact';
                }
                probe.classList.remove('small');
            }
        } else if (measure(details) >= abbrevAt) {
            next = 'abbrev';
            if (measure(abbreviate(details)) >= compactAt) next = 'compact';
        }
        probe.textContent = details;
        setDetailsMode(next);
    }, [details, effectiveDetailsWidth, isAncient, isEditable, marksCount, fontsTick]);

    const displayDetails = (detailsMode === 'full' || detailsMode === 'small') ? details : abbreviate(details);
    const detailsCompact = detailsMode === 'compact';
    const detailsSmall = detailsMode === 'small' || detailsMode === 'small-abbrev';

    // Avoid a scrollbar on the details field: re-derive the width from
    // scratch on every change — try 45%, and if the real textarea would
    // overflow its 7-row box at that width, step up by 8% and re-check, up
    // to a 90% cap. Recomputing from 45% each time (rather than only ever
    // growing from the last value) means it shrinks back down naturally when
    // text is edited shorter, not just grows. useLayoutEffect runs the probe
    // synchronously before paint, so the intermediate widths it tries are
    // never visible — only the final, settled width ever renders. This is a
    // plain DOM measurement of the one field being edited — no font/canvas
    // simulation, nothing hardcoded. The result is persisted on the coin, so
    // print/collection labels just read it with zero computation.
    useLayoutEffect(() => {
        if (!isEditable || !setDetailsWidth) return;
        // Ancients always use the full 90% details width — the format's Obv/
        // Rev/Mint lines need the room, and the abbreviation ladder sizes the
        // text instead. No width probe for those coins.
        if (ocreId) {
            if (detailsWidth !== 90) setDetailsWidth(90);
            return;
        }
        const field = labelRef.current && labelRef.current.querySelector('.details');
        if (!field) return;

        let width = 45;
        field.style.width = `${width}%`;
        while (field.scrollHeight > field.clientHeight + 1 && width < 90) {
            width = Math.min(width + 8, 90);
            field.style.width = `${width}%`;
        }
        if (width !== detailsWidth) setDetailsWidth(width);
    }, [details, detailsWidth, isEditable, setDetailsWidth]);

    // Ancients have no mintage (it's unknowable for these coins), so the
    // details box extends down to the mintage field's lower edge — the band
    // the mintage line would otherwise occupy. Measured from untransformed
    // layout sizes (offset*), so the preview's CSS scale wrapper can't skew
    // the math; 14cqw matches the .mintage rule in App.modules.css.
    useLayoutEffect(() => {
        const label = labelRef.current;
        if (!label) return;
        const field = label.querySelector('.details-stack-container .details');
        if (!field) return;
        if (!isAncient) {
            field.style.height = '';
            return;
        }
        const stack = field.offsetParent;
        const fieldTop = field.offsetTop + (stack && stack !== label ? stack.offsetTop : 0);
        const height = label.offsetHeight - 0.14 * label.offsetWidth - fieldTop;
        field.style.height = `${Math.max(0, height)}px`;
    }, [details, isAncient, isEditable, detailsMode, effectiveDetailsWidth, marksCount]);

    return (
        <div ref={labelRef} className={isEditable ? "parent-label-for-edit" : "parent-label-for-print"}>
            <span
                ref={probeRef}
                aria-hidden="true"
                className={`label details static-label${detailsMode === 'compact' ? ' compact' : ''}${detailsSmall ? ' small' : ''}`}
                style={{ position: 'absolute', visibility: 'hidden', left: -9999, width: `${effectiveDetailsWidth}%` }}
            >
                {details}
            </span>
            <LabelField
                isEditable={isEditable}
                placeholder="Year"
                value={year}
                className={"label date" + (year.length > 4 ? " narrow" : "")}
                onChange={(e) => setYear(e.target.value)}
            />

            <LabelField
                isEditable={isEditable}
                placeholder="Issuer"
                value={issuer}
                className={"label issuer" + (issuer.length > 18 ? " narrow" : "")}
                onChange={(e) => setIssuer(e.target.value)}
            />

            <LabelField
                isEditable={isEditable}
                placeholder="Denomination"
                value={denomination}
                as="textarea"
                rows={2}
                className={"label denomination" + (denomination.length > 10 ? " narrow" : "")}
                onChange={(e) => setDenomination(e.target.value)}
            />

            <LabelField
                isEditable={isEditable}
                placeholder="Grade"
                value={grade}
                className="label grade"
                onChange={(e) => setGrade(e.target.value)}
            />

            <LabelField
                isEditable={isEditable}
                placeholder="Grade Details"
                value={gradeDetails}
                as="textarea"
                rows={6}
                className="label grade-details"
                onChange={(e) => setGradeDetails(e.target.value)}
            />

            {!isAncient && (
                <LabelField
                    isEditable={isEditable}
                    placeholder="Mintage"
                    value={mintage}
                    className="label mintage"
                    onChange={(e) => setMintage(e.target.value)}
                />
            )}

            <LabelField
                isEditable={isEditable}
                placeholder="Ref"
                value={reference}
                as="textarea"
                rows={1}
                autoGrow
                className="label reference"
                onChange={(e) => setReference(e.target.value)}
            />

            <div className="details-stack-container">
                {marks && (
                    <div className="marks-picture-row">
                        {marks.map((mark, index) => (
                            <div key={index} className="marks-picture-wrapper">
                                <img src={mark.picture} className="marks-picture" alt="mark" />
                            </div>
                        ))}
                    </div>
                )}
                <LabelField
                    isEditable={isEditable}
                    placeholder="Details"
                    value={isEditable && detailsFocused ? details : displayDetails}
                    className={`label details${detailsCompact ? ' compact' : ''}${detailsSmall ? ' small' : ''}`}
                    as="textarea"
                    rows={7}
                    onChange={(e) => setDetails(e.target.value)}
                    onFocus={() => setDetailsFocused(true)}
                    onBlur={() => setDetailsFocused(false)}
                    style={{ width: `${effectiveDetailsWidth}%` }}
                />
            </div>
        </div>
    );
};

/**
 * BackLabelContainer Component
 * Handles the logic for displaying either a QR code or a fetched Sketch image.
 */

const BackLabelContainer = ({
    isEditable,
    composition, setComposition,
    physicalDetails, setPhysicalDetails,
    numistaNumber,
    ocreId = "",
    dateAdded, setDateAdded,
    visualTarget = "QR",
    sketchId = "",
    isGenerating = false,
    sketchPreview = false,
    legendObv = "",
    setLegendObv,
    legendRev = "",
    setLegendRev,
}) => {
    const [sketchData, setSketchData] = useState(null);
    const [showDiameterError, setShowDiameterError] = useState(false);
    const navigate = useNavigate();

    // Extract coin diameter from physicalDetails (e.g. "⌀ 25.75 mm")
    const coinDiameter = physicalDetails
        ? parseFloat(physicalDetails.match(/⌀\s*([\d.]+)/)?.[1] || '0')
        : 0;

    // Cap diameter at 45.5mm
    useEffect(() => {
        if (coinDiameter > 45.5) {
            setShowDiameterError(true);
        }
    }, [coinDiameter]);

    // Calculate size: mm for print, cqw for edit (label is 44mm = 100cqw)
    const LABEL_WIDTH_MM = 44;
    const sketchSize = coinDiameter
        ? (isEditable ? `${(coinDiameter / LABEL_WIDTH_MM) * 100}cqw` : `${coinDiameter}mm`)
        : '100%';

    // Whether the coin visual is actively being (re)generated. Used to fade the
    // whole coin — including the parts that overflow the .qr-code container on
    // large coins — rather than only the container box.
    const showGenerating = isGenerating && visualTarget !== "QR" && visualTarget !== "GALLERY";

    // Fetch the actual image string from the database whenever the sketchId changes.
    // sketchPreview mode skips the fetch entirely: the img src points at the
    // tiny immutable-cached /thumbnail/:id binary (~15KB vs the full PNG).
    useEffect(() => {
        if (sketchId && visualTarget !== "QR") {
            if (sketchPreview) {
                setSketchData(`${BASE_URL}/generate-sketch/thumbnail/${sketchId}`);
                return;
            }
            axios.get(`${BASE_URL}/generate-sketch/${sketchId}`)
                .then(res => {
                    setSketchData(res.data.imageData);
                })
                .catch(err => {
                    setSketchData(null);
                });
        } else {
            setSketchData(null);
        }
    }, [sketchId, visualTarget, coinDiameter, sketchPreview]);

    // Handle redirect after closing error modal
    const handleDiameterErrorClose = () => {
        setShowDiameterError(false);
        navigate("/");
    };

    return (
        <div className={isEditable ? "parent-label-for-edit" : "parent-label-for-print"}>
            <LabelField
                isEditable={isEditable}
                placeholder="Composition"
                value={composition}
                as="textarea"
                rows={3}
                autoGrow
                className="label composition"
                onChange={(e) => setComposition(e.target.value)}
            />
            <LabelField
                isEditable={isEditable}
                placeholder="Date Added"
                value={dateAdded}
                className="label date-added"
                onChange={(e) => setDateAdded(e.target.value)}
            />
            <LabelField
                isEditable={isEditable}
                placeholder="Physical Details"
                value={physicalDetails}
                as="textarea"
                rows={3}
                autoGrow
                className="label physical-details"
                onChange={(e) => setPhysicalDetails(e.target.value)}
            />
            <p className="label numista-number static-label">
                {numistaNumber ? `N# ${numistaNumber}` : ''}
            </p>
            <div
                className="qr-code"
                style={{
                    position: 'relative',
                    width: '100%',
                    overflow: visualTarget === "LEGENDS"
                        ? 'visible'
                        : (coinDiameter > 45.5 ? 'hidden' : 'visible'),
                    ...(visualTarget === "LEGENDS" ? {
                        top: '6cqw',
                        height: '80%',
                        padding: '1cqw',
                        alignItems: 'center',
                    } : {}),
                }}
            >
                {showGenerating && (
                    <div style={{
                        position: 'absolute',
                        top: 0, left: 0, right: 0, bottom: 0,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        zIndex: 30,
                        pointerEvents: 'all',
                    }}>
                        <div className="sketch-spinner" />
                    </div>
                )}
                {visualTarget === "LEGENDS" ? (
                    <div className="legends-block">
                        {/* Side captions only render when that legend has
                            content — an empty side is just omitted, and the
                            divider only separates two populated sides. */}
                        {legendObv && <div className="legend-caption">Obverse</div>}
                        <LabelField
                            isEditable={isEditable}
                            placeholder="Obverse legend"
                            value={legendObv}
                            as="textarea"
                            rows={2}
                            autoGrow
                            className="label legend legend-obv"
                            onChange={(e) => setLegendObv?.(e.target.value)}
                        />
                        {(legendObv && legendRev) && <hr className="legend-divider" />}
                        {legendRev && <div className="legend-caption legend-caption-reverse">Reverse</div>}
                        <LabelField
                            isEditable={isEditable}
                            placeholder="Reverse legend"
                            value={legendRev}
                            as="textarea"
                            rows={2}
                            autoGrow
                            className="label legend legend-rev"
                            onChange={(e) => setLegendRev?.(e.target.value)}
                        />
                    </div>
                ) : (visualTarget === "QR" || (!sketchId && visualTarget !== "GALLERY" && visualTarget !== "NUMISTA" && visualTarget !== "PASTED") || !sketchData) ? (
                    <QRCode
                        value={
                            numistaNumber
                                ? `https://en.numista.com/catalogue/pieces${numistaNumber}.html`
                                : ocreId
                                    ? `https://numismatics.org/ocre/id/${ocreId}`
                                    : `https://en.numista.com/catalogue/pieces${numistaNumber}.html`
                        }
                        style={{ width: "100%", height: "100%" }}
                        viewBox={`0 0 256 256`}
                    />
                ) : (
                    <>
                        {typeof sketchData === 'string' && sketchData.length > 0 ? (
                            <img
                                src={sketchData}
                                alt="Coin Sketch"
                                onError={() => setSketchData(null)}
                                style={{
                                    width: sketchSize,
                                    height: sketchSize,
                                    flexShrink: 0,
                                    mixBlendMode: 'multiply',
                                    display: 'block',
                                    zIndex: 10,
                                    position: 'relative',
                                    opacity: showGenerating ? 0.25 : 1,
                                    transition: 'opacity 0.15s ease',
                                }}
                            />
                        ) : (
                            <div className="sketch-warning">
                                ⚠️ Sketch data is empty or invalid
                            </div>
                        )}
                    </>
                )}
            </div>
            <Modal
                opened={showDiameterError}
                onClose={handleDiameterErrorClose}
                title="Diameter Too Large"
                centered
            >
                <p>The maximum supported coin diameter is <strong>45.5mm</strong>.<br/>Please enter a smaller value to continue.</p>
                <Button fullWidth mt="md" onClick={handleDiameterErrorClose}>
                    OK
                </Button>
            </Modal>
        </div>
    );
}

export { FrontLabelContainer, BackLabelContainer };
