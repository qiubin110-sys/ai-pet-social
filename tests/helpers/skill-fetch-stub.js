export function makeSkillFetchStub() {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const u = String(url);
    calls.push({ url: u, options });
    if (u.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
      const name = new URL(u).searchParams.get('name') || '';
      const coords = {
        成都: [30.67, 104.07],
        北京: [39.9, 116.4],
        上海: [31.22, 121.46],
        深圳: [22.54, 114.06],
        广州: [23.13, 113.26],
        杭州: [30.27, 120.15],
      };
      if (!coords[name]) {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        results: [{ name, latitude: coords[name][0], longitude: coords[name][1] }],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.startsWith('https://api.open-meteo.com/v1/forecast')) {
      return new Response(JSON.stringify({
        current: { temperature_2m: 15.2, apparent_temperature: 14.1, weather_code: 2, wind_speed_10m: 8 },
        daily: {
          temperature_2m_max: [18, 20],
          temperature_2m_min: [10, 11],
          precipitation_probability_max: [10, 60],
          weather_code: [2, 61],
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (/^https:\/\/(?:www\.|cn\.)?bing\.com\/search/.test(u)) {
      return new Response(`<!doctype html><html><body><ol id="b_results">
        <li class="b_algo"><h2><a href="https://example.com/chengdu-food">成都美食推荐</a></h2><div class="b_caption"><p>成都美食攻略与本地小吃清单</p></div></li>
        <li class="b_algo"><h2><a href="https://example.com/snacks">成都小吃指南</a></h2><p>担担面、钟水饺等</p></li>
      </ol></body></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (u.startsWith('https://example.com/article')) {
      return new Response(`<!doctype html><html><head><title>测试文章标题</title><script>bad()</script></head>
        <body><nav>导航菜单</nav><article><h1>测试文章标题</h1><p>这是真实网页正文第一段。</p><p>这是第二段内容。</p></article><footer>页脚</footer></body></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (u.startsWith('https://example.com/redirect-private')) {
      return new Response('', {
        status: 302,
        headers: { location: 'http://127.0.0.1/secret' },
      });
    }
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  };
  return { fetchImpl, calls };
}
