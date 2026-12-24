import * as React from 'react';
import HelpModal, { helpSectionTitle as sectionTitle, helpList as list, helpListItem as li } from '../components/HelpModal';
import { CATEGORIES, STEP_CLASS_CATEGORY, STEP_CLASS_LABEL } from './constants';

const CREDIT_LINKS = {
    bird: 'https://doi.org/10.1029/2001GC000252',
    gis: 'https://github.com/fraxen/tectonicplates',
    licence: 'https://opendatacommons.org/licenses/by/1-0/',
};

const creditLink = {color: 'inherit'};

// Codes that the legend draws as one line style, in model order.
function codesFor(category) {
    return Object.entries(STEP_CLASS_CATEGORY)
        .filter(([, key]) => key === category)
        .map(([code]) => code);
}

function HelpPanel({ open, onOpen, onClose, fabPosition = { top: 16, left: 112 } }) {
    return (
        <HelpModal
            open={open}
            onOpen={onOpen}
            onClose={onClose}
            title="Plate Tectonics — Guide"
            fabPosition={fabPosition}
            fabTitle="How to read this map"
        >
            <p style={{ marginTop: 8, color: 'var(--color-text-muted)' }}>
                The map shows the Earth&apos;s tectonic plates, the boundaries between them,
                and the mountain belts those boundaries have built. Drag to pan. Scroll or
                pinch to zoom. The Map / Globe switch shows the same layers on a flat map
                or a globe you can turn; the globe shows land and ocean without place
                names. On a wide screen the legend is at the top-left. On a phone
                it is in the Controls drawer.
            </p>

            <h3 style={sectionTitle}>Boundary step classes</h3>
            <p style={{ margin: '0 0 6px' }}>
                Each drawn edge is one step from the plate model. The model gives every
                step a three-letter class. The legend groups those classes into four line styles.
            </p>
            <ul style={list}>
                <li style={li}>
                    <strong>{CATEGORIES.convergent.label}</strong> ({codesFor('convergent').join(', ')})
                    — the plates move toward each other.
                    {' '}{STEP_CLASS_LABEL.CCB} is on land; {STEP_CLASS_LABEL.OCB} is on the ocean floor.
                </li>
                <li style={li}>
                    <strong>{CATEGORIES.ridge.label}</strong> ({codesFor('ridge').join(', ')})
                    — the plates move apart.
                    {' '}{STEP_CLASS_LABEL.CRB} is a rift on land; {STEP_CLASS_LABEL.OSR} is where new ocean floor forms.
                </li>
                <li style={li}>
                    <strong>{CATEGORIES.transform.label}</strong> ({codesFor('transform').join(', ')})
                    — the plates slide past each other.
                    {' '}{STEP_CLASS_LABEL.CTF} is on land; {STEP_CLASS_LABEL.OTF} is in the ocean.
                </li>
                <li style={li}>
                    <strong>{CATEGORIES.subduction.label}</strong> ({codesFor('subduction').join(', ')})
                    — one plate bends down beneath the other. The teeth sit on the plate that stays on top.
                </li>
            </ul>

            <h3 style={sectionTitle}>Orogens</h3>
            <p style={{ margin: '0 0 6px' }}>
                An orogen is a mountain belt: crust thickened where plates have collided
                or slid. The tan areas are those belts (the Alps, Persia–Tibet–Burma, and
                Alaska–Yukon are three of them). The legend&apos;s Orogeny box shows and hides
                every belt at once. The areas themselves are not clickable.
            </p>

            <h3 style={sectionTitle}>Plate codes</h3>
            <p style={{ margin: '0 0 6px' }}>
                Each plate has a full name and a two-letter code. PA is the Pacific plate,
                NA is North America, and AU is Australia; the other plates use the same
                kind of code. Click a plate to open its name and code.
            </p>
            <p style={{ margin: '0 0 6px' }}>
                A boundary names the two plates that meet. The first code is the plate on
                the left as you travel from the start of the step to the end, and the
                second is the plate on the right. A hyphen separates the codes when the
                step has no subduction mark. A slash (/) means the right-hand plate goes
                under the left. A backslash (\) means the left-hand plate goes under the
                right. Teeth are drawn only on subduction steps.
            </p>
            <p style={{ margin: '0 0 6px' }}>
                Hover a boundary, or tap one on a phone. The tooltip spells both codes out
                as full names. Relative velocity is how fast the left plate moves against
                the right, in millimetres per year. Divergence is the opening or closing
                rate (Bird&apos;s VELOCITYDI): a positive number means the plates move apart,
                and a negative number is convergence, shown here as a positive convergence
                rate. Slip is the sideways rate (Bird&apos;s VELOCITYRI): positive is
                right-lateral, the opposite plate moving to the right, and negative is
                left-lateral.
            </p>

            <h3 style={sectionTitle}>Data source</h3>
            <p style={{ margin: '0 0 6px' }}>
                Plates, boundaries, orogens, and velocities are Peter Bird&apos;s PB2002 model,{' '}
                <a href={CREDIT_LINKS.bird} style={creditLink} target="_blank" rel="noopener noreferrer">
                    Bird (2003)
                </a>
                , <em>An updated digital model of plate boundaries</em>, Geochemistry,
                Geophysics, Geosystems 4(3), 1027. The map uses the GIS conversion by{' '}
                <a href={CREDIT_LINKS.gis} style={creditLink} target="_blank" rel="noopener noreferrer">
                    Hugo Ahlenius, Nordpil
                </a>
                , under the{' '}
                <a href={CREDIT_LINKS.licence} style={creditLink} target="_blank" rel="noopener noreferrer">
                    Open Data Commons Attribution License (ODC-By) 1.0
                </a>
                . The model describes the plates as of March 2003.
            </p>
        </HelpModal>
    );
}

export default React.memo(HelpPanel);
