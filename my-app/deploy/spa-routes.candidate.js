// Candidate CloudFront Function (viewer-request) for makoa.link.
// Publish only after separate approval; this file is not the live function.
// Canonical routes use their prerendered shells. The old population alias is
// redirected before route lookup. Files, data paths, and unknown paths pass
// through so the distribution's existing origin 404 behavior still applies.
var NAMES = {
    bio: 'Bio',
    density: 'Density',
    hurricane: 'Hurricane',
    royaltree: 'RoyalTree',
    snow: 'Snow',
    tectonics: 'Tectonics',
    tides: 'Tides'
};

function preservedQuery(querystring) {
    var parts = [];
    Object.keys(querystring || {}).forEach(function (key) {
        var entry = querystring[key] || {};
        var values = entry.multiValue || [entry.value || ''];
        values.forEach(function (value) {
            parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
        });
    });
    return parts.length ? '?' + parts.join('&') : '';
}

function handler(event) {
    var request = event.request;
    var uri = request.uri;
    var last = uri.substring(uri.lastIndexOf('/') + 1);
    if (last.indexOf('.') !== -1) return request;

    var slash = uri.length > 1 && uri.charAt(uri.length - 1) === '/';
    var key = uri.replace(/\/+$/, '').replace(/^\//, '').toLowerCase();
    if (key === 'population') {
        return {
            statusCode: 308,
            statusDescription: 'Permanent Redirect',
            headers: {
                location: { value: '/Density' + preservedQuery(request.querystring) }
            }
        };
    }
    if (key === '') {
        request.uri = '/index.html';
        return request;
    }

    var name = NAMES[key];
    if (!name) return request;
    request.uri = slash ? '/' + name + '/index.html' : '/' + name + '.html';
    return request;
}
